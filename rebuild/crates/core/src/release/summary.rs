use std::sync::LazyLock;

use crate::peers::{read_peer_filters, store_now};
use domain::search::{RankedSource, SourceCheck, comparison_columns, is_contested, rank_sources};
use domain::{
    Catalog, DEFAULT_QUEUE_WAIT_MS, DiscogsId, FoundBy, History, LastSearch, PeerName, Position,
    QualityTier, ReleaseId, Rollup, Scope, SourceFile, Timestamp, Track, Transfer, TransferState,
    moves_on_at,
};
use rusqlite::{Connection, Row};

use super::columns::{from_i64, scope_from_sql};
use super::store::load_release;
use crate::jobs::{JobFailure, RELEASE_LIMIT, failures_for_release};
use crate::settings::read_ranking;
use crate::store::StoreError;

/// One row of the library list: who, what, and the counts its status is derived from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseSummary {
    pub id: ReleaseId,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub thumb_url: Option<String>,
    pub scope: Scope,
    pub rollup: Rollup,
    pub search: SearchActivity,
}

/// Whether a release or track search for the release is waiting or running, read from the job queue: claims
/// change it without touching the release, so it is never stored on the row.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SearchActivity {
    #[default]
    Idle,
    /// Waiting for a free search slot, the engine, or a retry.
    Queued,
    Searching,
}

/// 2 while one runs, 1 while one waits, NULL otherwise. Matches `jobs_searches_by_release`.
const SEARCH_ACTIVITY: &str = "(SELECT max(j.state = 'running') + 1 FROM jobs j \
     WHERE j.release_id = r.id AND j.slot_group = 'search' AND j.state IN ('queued', 'running'))";

/// The release page: the list row, the whole catalog entry, the tracklist and what searches found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseDetail {
    pub summary: ReleaseSummary,
    pub catalog: Catalog,
    pub discogs: Option<DiscogsId>,
    pub added_at: Option<Timestamp>,
    pub tracks: Vec<Track>,
    /// In acquisition-rank order: the first is the one to take.
    pub candidates: Vec<Candidate>,
    /// What the page's Download would queue: best file per wanted, missing track.
    pub plan: domain::GapPlan,
    /// The best candidate is incomplete and another tier holds nearly as much (8.3).
    pub contested: bool,
    /// When contested, the candidates to compare side by side, as indexes into `candidates`; empty otherwise.
    pub comparison: Vec<usize>,
    pub last_search: Option<LastSearch>,
    /// Transfers still running on Soulseek (story 6.1, 6.3).
    pub active_transfers: Vec<ActiveTransfer>,
    /// Jobs that gave up on this release, with the reason and the track. Kept after the Jobs monitor is cleared.
    pub failures: Vec<JobFailure>,
}

/// One row on the release or transfers page while a download is active.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActiveTransfer {
    /// The transfer's own id, which is what the telemetry table is keyed by (row 6.1's speed).
    pub id: domain::TransferId,
    pub track: Position,
    pub peer: PeerName,
    pub state: TransferState,
    /// When a queued file will move to the next source (story 6.3).
    pub moves_on_at: Option<Timestamp>,
}

/// A source as the release page shows it, ranked under the current settings.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub peer: PeerName,
    pub directory: String,
    pub found_by: FoundBy,
    pub tier: QualityTier,
    pub check: SourceCheck,
    pub flagged_files: u32,
    pub files: u32,
    /// For each track of the release, whether this source holds it.
    pub covers: Vec<bool>,
    /// For each track, the file this source would supply, or `None`. Aligned with `covers`.
    pub tracks: Vec<Option<SourceFile>>,
    /// Files in the folder that match no track of the release.
    pub extras: u32,
    /// For each track, whether the file's own name is an exact title match rather than a fuzzy note.
    pub verified: Vec<bool>,
    pub below_floor: bool,
    pub partial: bool,
    pub free_slot: bool,
    pub upload_speed: u64,
    pub queue_length: u32,
    /// S7: queues this peer has let expire. Non-zero means it is offered after a clean peer at the same tier, and the
    /// page tones its name so the user knows why it is second.
    pub queue_burns: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryEntry {
    pub at: Timestamp,
    pub entry: History,
}

/// What `summary_from_row` reads, from `releases r`. The rollup is the stored one, written with every save.
pub(super) static SUMMARY_COLUMNS: LazyLock<String> = LazyLock::new(|| {
    format!(
        "r.id, r.artist, r.title, r.scope, r.hunt = 'hunting', r.track_count, r.wanted_count, r.filed_count, \
         r.wanted_missing_count, r.active_transfer_count, r.year, r.thumb_url, r.source_count, {SEARCH_ACTIVITY}, \
         r.skipped_at IS NOT NULL"
    )
});

/// Every release, artist order. Tests only; the app pages through `list_releases`.
#[cfg(feature = "testing")]
pub fn list_summaries(conn: &Connection) -> Result<Vec<ReleaseSummary>, StoreError> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT {} FROM releases r
         ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id",
        *SUMMARY_COLUMNS
    ))?;
    let mut rows = statement.query([])?;
    let mut summaries = Vec::new();
    while let Some(row) = rows.next()? {
        summaries.push(summary_from_row(row)?);
    }
    Ok(summaries)
}

/// One release, from one consistent load: the rollup is computed from the same tracks it returns.
pub fn get_release(conn: &Connection, id: ReleaseId) -> Result<Option<ReleaseDetail>, StoreError> {
    let Some(release) = load_release(conn, id)? else {
        return Ok(None);
    };
    let search = activity_from_sql(conn.query_row(
        &format!("SELECT {SEARCH_ACTIVITY} FROM releases r WHERE r.id = ?1"),
        [id.0],
        |row| row.get(0),
    )?)?;
    let now = store_now(conn)?;
    let peers = read_peer_filters(conn, now)?;
    let ranking = read_ranking(conn)?;
    let ranked = rank_sources(&release, ranking, &peers);
    // The page's plan comes from the same ranking and file mapping as the candidate list, so the two cannot
    // disagree about which peer supplies a track.
    let plan = domain::plan_ranked(&release, &ranked, ranking, &peers);
    let contested = is_contested(&ranked, &release.tracks);
    let comparison = if contested {
        comparison_columns(&ranked)
            .iter()
            .map(|source| source.rank - 1)
            .collect()
    } else {
        Vec::new()
    };
    let candidates = ranked
        .iter()
        .map(|ranked| candidate(ranked, &peers, &release))
        .collect();
    let active_transfers = release
        .transfers
        .iter()
        .filter(|transfer| transfer.state.is_active())
        .map(active_transfer)
        .collect();
    let failures = failures_for_release(conn, id, RELEASE_LIMIT)?;
    Ok(Some(ReleaseDetail {
        summary: ReleaseSummary {
            id: release.id,
            rollup: Rollup::of(&release),
            search,
            artist: release.catalog.artist.clone(),
            title: release.catalog.title.clone(),
            year: release.catalog.year,
            thumb_url: release.catalog.thumb_url.clone(),
            scope: release.scope,
        },
        catalog: release.catalog,
        discogs: release.discogs,
        added_at: release.added_at,
        tracks: release.tracks,
        candidates,
        plan,
        contested,
        comparison,
        last_search: release.last_search,
        active_transfers,
        failures,
    }))
}

fn active_transfer(transfer: &Transfer) -> ActiveTransfer {
    let moves_on_at = match transfer.state {
        TransferState::QueuedAtPeer { since } => Some(moves_on_at(since, DEFAULT_QUEUE_WAIT_MS)),
        TransferState::Requested
        | TransferState::InProgress { .. }
        | TransferState::Completed
        | TransferState::Failed(_) => None,
    };
    ActiveTransfer {
        id: transfer.id.clone(),
        track: transfer.track.clone(),
        peer: transfer.peer.clone(),
        state: transfer.state.clone(),
        moves_on_at,
    }
}

fn candidate(
    ranked: &RankedSource<'_>,
    peers: &domain::PeerFilters,
    release: &domain::Release,
) -> Candidate {
    let source = ranked.source;
    let tracks: Vec<Option<SourceFile>> = ranked
        .tracks
        .iter()
        .map(|file| file.and_then(|index| source.files.get(index).cloned()))
        .collect();
    let matched = tracks.iter().flatten().count();
    Candidate {
        peer: source.peer.clone(),
        directory: source.directory.clone(),
        found_by: source.found_by.clone(),
        tier: ranked.tier,
        check: ranked.verdict.check,
        flagged_files: ranked.verdict.flagged_files,
        files: u32::try_from(source.files.len()).unwrap_or(u32::MAX),
        covers: ranked.tracks.iter().map(Option::is_some).collect(),
        tracks,
        extras: u32::try_from(source.files.len().saturating_sub(matched)).unwrap_or(u32::MAX),
        verified: ranked
            .tracks
            .iter()
            .enumerate()
            .map(|(index, file)| {
                file.is_some_and(|file| {
                    let Some(source_file) = source.files.get(file) else {
                        return false;
                    };
                    let Some(track) = release.tracks.get(index) else {
                        return false;
                    };
                    domain::search::verified_match(
                        &source_file.path,
                        &track.title,
                        Some(&release.catalog.artist),
                        source_file.length_secs,
                        track.duration,
                    )
                })
            })
            .collect(),
        below_floor: ranked.below_floor,
        partial: ranked.partial,
        free_slot: source.free_slot,
        upload_speed: source.upload_speed,
        queue_length: source.queue_length,
        queue_burns: peers.queue_burns.get(&source.peer).copied().unwrap_or(0),
    }
}

fn activity_from_sql(value: Option<i64>) -> Result<SearchActivity, StoreError> {
    match value {
        None => Ok(SearchActivity::Idle),
        Some(1) => Ok(SearchActivity::Queued),
        Some(2) => Ok(SearchActivity::Searching),
        Some(other) => Err(StoreError::Corrupt {
            column: "jobs.search_activity",
            value: other.to_string(),
        }),
    }
}

/// The release timeline (S6), oldest first.
pub fn history(conn: &Connection, id: ReleaseId) -> Result<Vec<HistoryEntry>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT at, entry FROM release_history WHERE release_id = ?1 ORDER BY at, id",
    )?;
    let mut rows = statement.query([id.0])?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next()? {
        let entry: String = row.get(1)?;
        let decoded = serde_json::from_str(&entry).map_err(|error| StoreError::Corrupt {
            column: "release_history.entry",
            value: format!("{entry} ({error})"),
        })?;
        entries.push(HistoryEntry {
            at: Timestamp(row.get(0)?),
            entry: decoded,
        });
    }
    Ok(entries)
}

pub(super) fn summary_from_row(row: &Row<'_>) -> Result<ReleaseSummary, StoreError> {
    Ok(ReleaseSummary {
        id: ReleaseId(row.get(0)?),
        artist: row.get(1)?,
        title: row.get(2)?,
        year: row.get(10)?,
        thumb_url: row.get(11)?,
        scope: scope_from_sql(&row.get::<_, String>(3)?)?,
        rollup: Rollup {
            hunting: row.get(4)?,
            tracks: from_i64(row.get(5)?, "rollup.tracks")?,
            wanted: from_i64(row.get(6)?, "rollup.wanted")?,
            filed: from_i64(row.get(7)?, "rollup.filed")?,
            wanted_missing: from_i64(row.get(8)?, "rollup.wanted_missing")?,
            active_transfers: from_i64(row.get(9)?, "rollup.active_transfers")?,
            // One input of `Rollup::status()` the other rollup columns don't carry: without it a skipped release
            // (no wanted tracks) would read as Never hunted in the list, contradicting its stored status.
            skipped: row.get(14)?,
            sources: from_i64(row.get(12)?, "rollup.sources")?,
        },
        search: activity_from_sql(row.get(13)?)?,
    })
}
