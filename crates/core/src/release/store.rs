#![cfg_attr(
    not(any(debug_assertions, feature = "testing")),
    expect(
        unreachable_pub,
        reason = "pub so `dss_core::testing` can re-export it"
    )
)]

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::time::Duration;

use domain::{
    Catalog, DiscogsId, FileId, HuntState, PeerName, Position, Release, ReleaseId, Rollup,
    Timestamp, Track, TrackHunt, TrackOutcome, TrackRetry, Transfer, TransferId, TransferState,
};
use rusqlite::{Connection, OptionalExtension, Row, ToSql, named_params};

use super::columns::{
    failure_from_sql, failure_to_sql, from_i64, scope_from_sql, scope_to_sql, status_to_sql,
    to_i64, transfer_state_name,
};
use super::sources::{
    load_search_state, load_search_states, load_sources, load_sources_for, memory_from_sql,
    memory_to_sql, save_search_state,
};
use crate::store::StoreError;

/// Reserves a new release id and stores `Release::empty` under it. Call inside the transaction that saves the
/// first decision, so a rejected listing leaves nothing behind.
pub(super) fn insert_empty_release(conn: &Connection) -> Result<Release, StoreError> {
    let empty = Release::empty(ReleaseId(0));
    let header = Header::of(&empty)?;
    let rollup = RollupRow::of(&empty);
    let id = conn.query_row(
        &format!(
            "INSERT INTO releases ({HEADER_COLUMNS}, {ROLLUP_COLUMNS})
             VALUES ({HEADER_VALUES}, {ROLLUP_VALUES}) RETURNING id"
        ),
        header.params(None, &rollup).as_slice(),
        |row| row.get(0),
    )?;
    Ok(Release::empty(ReleaseId(id)))
}

/// The id of the release linked to a Discogs release, if this library has it.
pub(crate) fn release_id_for_discogs(
    conn: &Connection,
    discogs: DiscogsId,
) -> Result<Option<ReleaseId>, StoreError> {
    Ok(conn
        .query_row(
            "SELECT id FROM releases WHERE discogs_id = ?1",
            [discogs.0],
            |row| row.get(0).map(ReleaseId),
        )
        .optional()?)
}

/// Creates a row holding `Release::empty`, for a release about to be kept from manual search (P6).
pub(crate) fn create_empty_release(conn: &Connection) -> Result<ReleaseId, StoreError> {
    Ok(insert_empty_release(conn)?.id)
}

/// One in-flight transfer across releases, for the transfer monitor poll wave.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ActiveTransferRow {
    pub release_id: ReleaseId,
    pub id: TransferId,
    pub peer: PeerName,
    pub state: TransferState,
}

pub(crate) fn list_active_transfers(
    conn: &Connection,
) -> Result<Vec<ActiveTransferRow>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT release_id, id, peer, state, queued_since, bytes, failure
         FROM transfers
         WHERE state IN ('requested', 'queued_at_peer', 'in_progress')
         ORDER BY release_id, ordinal",
    )?;
    let mut rows = statement.query([])?;
    let mut actives = Vec::new();
    while let Some(row) = rows.next()? {
        actives.push(ActiveTransferRow {
            release_id: ReleaseId(row.get(0)?),
            id: TransferId(row.get(1)?),
            peer: PeerName(row.get(2)?),
            state: transfer_state_from_columns(
                &row.get::<_, String>(3)?,
                row.get(4)?,
                row.get(5)?,
                row.get(6)?,
            )?,
        });
    }
    Ok(actives)
}

pub(crate) fn claimed_library_folders(
    conn: &Connection,
    except: ReleaseId,
) -> Result<HashSet<PathBuf>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT library_path FROM releases WHERE library_path IS NOT NULL AND id != ?1",
    )?;
    let rows = statement.query_map([except.0], |row| row.get::<_, String>(0))?;
    Ok(rows.filter_map(Result::ok).map(PathBuf::from).collect())
}

pub fn load_release(conn: &Connection, id: ReleaseId) -> Result<Option<Release>, StoreError> {
    let header = conn
        .query_row(
            &format!("SELECT {HEADER_COLUMNS} FROM releases WHERE id = ?1"),
            [id.0],
            Header::from_row,
        )
        .optional()?;
    let Some(header) = header else {
        return Ok(None);
    };
    let mut release = header.into_release(id, load_tracks(conn, id)?, load_transfers(conn, id)?)?;
    let search = load_search_state(conn, id)?;
    release.last_search = search.last_search;
    release.query_memory = search.query_memory;
    release.sources = load_sources(conn, id)?;
    Ok(Some(release))
}

/// Ids one batch binds. `SQLite`'s built-in limit is 32 766 values, and a large library can have more incomplete
/// releases than that.
pub(super) const LOAD_BATCH: usize = 1_000;

/// Loads many releases, one query per table per batch. `load_release` for a screen that ranks a page or a library's
/// worth: Needs you and the list's progress bar read every release they show, and a load each is the read pool's
/// budget.
pub fn load_releases(
    conn: &Connection,
    releases: &[ReleaseId],
) -> Result<HashMap<ReleaseId, Release>, StoreError> {
    let mut loaded = HashMap::with_capacity(releases.len());
    for batch in releases.chunks(LOAD_BATCH) {
        loaded.extend(load_releases_batch(conn, batch)?);
    }
    Ok(loaded)
}

pub(super) fn load_releases_batch(
    conn: &Connection,
    releases: &[ReleaseId],
) -> Result<HashMap<ReleaseId, Release>, StoreError> {
    if releases.is_empty() {
        return Ok(HashMap::new());
    }
    let placeholders = crate::store::sql_placeholders(releases.len());
    let ids = || releases.iter().map(|release| release.0);

    let mut headers = HashMap::with_capacity(releases.len());
    {
        let mut statement = conn.prepare(&format!(
            "SELECT {HEADER_COLUMNS}, id FROM releases WHERE id IN ({placeholders})"
        ))?;
        let mut rows = statement.query(rusqlite::params_from_iter(ids()))?;
        while let Some(row) = rows.next()? {
            headers.insert(ReleaseId(row.get(21)?), Header::from_row(row)?);
        }
    }

    let mut tracks: HashMap<ReleaseId, Vec<Track>> = HashMap::with_capacity(headers.len());
    {
        let mut statement = conn.prepare(&format!(
            "SELECT position, title, duration_ms, wanted, outcome, filed_file_id, query_memory, hunt_misses,
                 hunt_next_try_at, retry_attempts, retry_next_try_at, filed_path, release_id
             FROM tracks WHERE release_id IN ({placeholders}) ORDER BY release_id, ordinal"
        ))?;
        let mut rows = statement.query(rusqlite::params_from_iter(ids()))?;
        while let Some(row) = rows.next()? {
            let release = ReleaseId(row.get(12)?);
            tracks
                .entry(release)
                .or_default()
                .push(track_from_row(row)?);
        }
    }

    let mut transfers: HashMap<ReleaseId, Vec<Transfer>> = HashMap::with_capacity(headers.len());
    {
        let mut statement = conn.prepare(&format!(
            "SELECT id, position, peer, state, queued_since, bytes, failure, remote_path, release_id
             FROM transfers WHERE release_id IN ({placeholders}) ORDER BY release_id, ordinal"
        ))?;
        let mut rows = statement.query(rusqlite::params_from_iter(ids()))?;
        while let Some(row) = rows.next()? {
            let release = ReleaseId(row.get(8)?);
            transfers
                .entry(release)
                .or_default()
                .push(transfer_from_row(row)?);
        }
    }

    let mut search = load_search_states(conn, releases)?;
    let mut sources = load_sources_for(conn, releases)?;
    let mut loaded = HashMap::with_capacity(headers.len());
    for (id, header) in headers {
        let mut release = header.into_release(
            id,
            tracks.remove(&id).unwrap_or_default(),
            transfers.remove(&id).unwrap_or_default(),
        )?;
        let state = search.remove(&id).unwrap_or_default();
        release.last_search = state.last_search;
        release.query_memory = state.query_memory;
        release.sources = sources.remove(&id).unwrap_or_default();
        loaded.insert(id, release);
    }
    Ok(loaded)
}

/// Writes only the rows that differ between `before` (what was loaded, `None` for a new release) and
/// `after`. Call inside the transaction that also records the decision's jobs and history.
pub fn save_release(
    conn: &Connection,
    before: Option<&Release>,
    after: &Release,
) -> Result<(), StoreError> {
    save_header(conn, before, after)?;

    let old_tracks: HashMap<&Position, (usize, &Track)> = before
        .map(|release| {
            release
                .tracks
                .iter()
                .enumerate()
                .map(|(ordinal, track)| (&track.position, (ordinal, track)))
                .collect()
        })
        .unwrap_or_default();
    let old_transfers: HashMap<&TransferId, (usize, &Transfer)> = before
        .map(|release| {
            release
                .transfers
                .iter()
                .enumerate()
                .map(|(ordinal, transfer)| (&transfer.id, (ordinal, transfer)))
                .collect()
        })
        .unwrap_or_default();

    for id in old_transfers.keys() {
        if !after.transfers.iter().any(|transfer| &&transfer.id == id) {
            conn.execute("DELETE FROM transfers WHERE id = ?1", [&id.0])?;
        }
    }
    for position in old_tracks.keys() {
        if after.track(position).is_none() {
            conn.execute(
                "DELETE FROM tracks WHERE release_id = ?1 AND position = ?2",
                (after.id.0, &position.0),
            )?;
        }
    }

    for (ordinal, track) in after.tracks.iter().enumerate() {
        if old_tracks.get(&track.position) != Some(&(ordinal, track)) {
            upsert_track(conn, after.id, ordinal, track)?;
        }
    }

    // Deactivations first, so the one-active-transfer-per-track index never sees two at once.
    let mut changed: Vec<(usize, &Transfer)> = after
        .transfers
        .iter()
        .enumerate()
        .filter(|(ordinal, transfer)| {
            old_transfers.get(&transfer.id) != Some(&(*ordinal, *transfer))
        })
        .collect();
    changed.sort_by_key(|(_, transfer)| transfer.state.is_active());
    for (ordinal, transfer) in changed {
        upsert_transfer(conn, after.id, ordinal, transfer)?;
    }
    save_search_state(conn, before, after)?;
    Ok(())
}

fn save_header(
    conn: &Connection,
    before: Option<&Release>,
    after: &Release,
) -> Result<(), StoreError> {
    let header = Header::of(after)?;
    let rollup = RollupRow::of(after);
    match before {
        None => {
            conn.execute(
                &format!(
                    "INSERT INTO releases (id, {HEADER_COLUMNS}, {ROLLUP_COLUMNS})
                     VALUES (:id, {HEADER_VALUES}, {ROLLUP_VALUES})"
                ),
                header.params(Some(&after.id.0), &rollup).as_slice(),
            )?;
        }
        Some(old) if header_differs(old, after) => {
            conn.execute(
                "UPDATE releases SET discogs_id = :discogs_id, artist = :artist, title = :title, year = :year,
                     genres = :genres, styles = :styles, label = :label, catalog_number = :catalog_number,
                     format = :format, cover_url = :cover_url, thumb_url = :thumb_url, scope = :scope,
                     added_at = :added_at, tracklist_fetched = :tracklist_fetched, hunt = :hunt,
                     hunting_since = :hunting_since, skipped_at = :skipped_at,
                     hunt_paused_at = :hunt_paused_at, library_path = :library_path,
                     last_filed_at = :last_filed_at, download_requested_at = :download_requested_at,
                     track_count = :track_count,
                     wanted_count = :wanted_count, filed_count = :filed_count,
                     wanted_missing_count = :wanted_missing_count,
                     active_transfer_count = :active_transfer_count, source_count = :source_count,
                     status = :status
                 WHERE id = :id",
                header.params(Some(&after.id.0), &rollup).as_slice(),
            )?;
        }
        Some(_) => {}
    }
    if before.is_none_or(|old| old.catalog.genres != after.catalog.genres) {
        write_genres(conn, after)?;
    }
    if before.is_none_or(|old| old.catalog.styles != after.catalog.styles) {
        write_styles(conn, after)?;
    }
    Ok(())
}

fn write_genres(conn: &Connection, release: &Release) -> Result<(), StoreError> {
    conn.prepare_cached("DELETE FROM release_genres WHERE release_id = ?1")?
        .execute([release.id.0])?;
    let mut insert = conn.prepare_cached(
        "INSERT OR IGNORE INTO release_genres (genre, release_id) VALUES (?1, ?2)",
    )?;
    for genre in &release.catalog.genres {
        insert.execute((genre, release.id.0))?;
    }
    Ok(())
}

/// The same mirror for styles, which is the facet a collector actually filters by.
fn write_styles(conn: &Connection, release: &Release) -> Result<(), StoreError> {
    conn.prepare_cached("DELETE FROM release_styles WHERE release_id = ?1")?
        .execute([release.id.0])?;
    let mut insert = conn.prepare_cached(
        "INSERT OR IGNORE INTO release_styles (style, release_id) VALUES (?1, ?2)",
    )?;
    for style in &release.catalog.styles {
        insert.execute((style, release.id.0))?;
    }
    Ok(())
}

fn header_differs(a: &Release, b: &Release) -> bool {
    a.discogs != b.discogs
        || a.catalog != b.catalog
        || a.scope != b.scope
        || a.added_at != b.added_at
        || a.tracklist_fetched != b.tracklist_fetched
        || a.hunt != b.hunt
        || a.library_folder != b.library_folder
        || a.last_filed_at != b.last_filed_at
        || a.download_requested_at != b.download_requested_at
        || Rollup::of(a) != Rollup::of(b)
}

/// The `releases` columns besides `id`, in the order `Header::from_row` reads them.
const HEADER_COLUMNS: &str = "discogs_id, artist, title, year, genres, styles, label, catalog_number, format, \
     cover_url, thumb_url, scope, added_at, tracklist_fetched, hunt, hunting_since, skipped_at, hunt_paused_at, \
     library_path, last_filed_at, download_requested_at";
const HEADER_VALUES: &str = ":discogs_id, :artist, :title, :year, :genres, :styles, :label, :catalog_number, \
     :format, :cover_url, :thumb_url, :scope, :added_at, :tracklist_fetched, :hunt, :hunting_since, :skipped_at, \
     :hunt_paused_at, :library_path, :last_filed_at, :download_requested_at";
/// Written with the header, never read back by `load_release` (which derives the rollup from the tracks).
const ROLLUP_COLUMNS: &str = "track_count, wanted_count, filed_count, wanted_missing_count, \
     active_transfer_count, source_count, status";
const ROLLUP_VALUES: &str = ":track_count, :wanted_count, :filed_count, :wanted_missing_count, \
     :active_transfer_count, :source_count, :status";

/// One `releases` row as SQL values.
struct Header {
    discogs: Option<i64>,
    catalog: Catalog,
    genres: String,
    styles: String,
    scope: String,
    added_at: Option<i64>,
    tracklist_fetched: bool,
    hunt: String,
    hunting_since: Option<i64>,
    skipped_at: Option<i64>,
    hunt_paused_at: Option<i64>,
    library_path: Option<String>,
    last_filed_at: Option<i64>,
    download_requested_at: Option<i64>,
}

/// The stored rollup of a release, as SQL values.
struct RollupRow {
    rollup: Rollup,
    status: &'static str,
}

impl RollupRow {
    fn of(release: &Release) -> Self {
        let rollup = Rollup::of(release);
        Self {
            rollup,
            status: status_to_sql(rollup.status()),
        }
    }

    fn params(&self) -> [(&'static str, &dyn ToSql); 7] {
        [
            (":track_count", &self.rollup.tracks),
            (":wanted_count", &self.rollup.wanted),
            (":filed_count", &self.rollup.filed),
            (":wanted_missing_count", &self.rollup.wanted_missing),
            (":active_transfer_count", &self.rollup.active_transfers),
            (":source_count", &self.rollup.sources),
            (":status", &self.status),
        ]
    }
}

impl Header {
    fn of(release: &Release) -> Result<Self, StoreError> {
        let (hunt, hunting_since) = hunt_to_sql(release.hunt);
        Ok(Self {
            discogs: release.discogs.map(|id| id.0),
            catalog: release.catalog.clone(),
            genres: serde_json::to_string(&release.catalog.genres)?,
            styles: serde_json::to_string(&release.catalog.styles)?,
            scope: scope_to_sql(release.scope).to_owned(),
            added_at: release.added_at.map(|at| at.0),
            tracklist_fetched: release.tracklist_fetched,
            hunt: hunt.to_owned(),
            hunting_since,
            skipped_at: release.skipped_at.map(|at| at.0),
            hunt_paused_at: release.hunt_paused_at.map(|at| at.0),
            download_requested_at: release.download_requested_at.map(|at| at.0),
            library_path: release.library_folder.clone(),
            last_filed_at: release.last_filed_at.map(|at| at.0),
        })
    }

    /// Without an id, the database picks one.
    fn params<'a>(
        &'a self,
        id: Option<&'a i64>,
        rollup: &'a RollupRow,
    ) -> Vec<(&'static str, &'a dyn ToSql)> {
        let mut params: Vec<(&'static str, &'a dyn ToSql)> = vec![
            (":discogs_id", &self.discogs),
            (":artist", &self.catalog.artist),
            (":title", &self.catalog.title),
            (":year", &self.catalog.year),
            (":genres", &self.genres),
            (":styles", &self.styles),
            (":label", &self.catalog.label),
            (":catalog_number", &self.catalog.catalog_number),
            (":format", &self.catalog.format),
            (":cover_url", &self.catalog.cover_url),
            (":thumb_url", &self.catalog.thumb_url),
            (":scope", &self.scope),
            (":added_at", &self.added_at),
            (":tracklist_fetched", &self.tracklist_fetched),
            (":hunt", &self.hunt),
            (":hunting_since", &self.hunting_since),
            (":skipped_at", &self.skipped_at),
            (":hunt_paused_at", &self.hunt_paused_at),
            (":download_requested_at", &self.download_requested_at),
            (":library_path", &self.library_path),
            (":last_filed_at", &self.last_filed_at),
        ];
        params.extend(rollup.params());
        if let Some(id) = id {
            params.push((":id", id));
        }
        params
    }

    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            discogs: row.get(0)?,
            catalog: Catalog {
                artist: row.get(1)?,
                title: row.get(2)?,
                year: row.get(3)?,
                genres: Vec::new(),
                styles: Vec::new(),
                label: row.get(6)?,
                catalog_number: row.get(7)?,
                format: row.get(8)?,
                cover_url: row.get(9)?,
                thumb_url: row.get(10)?,
            },
            genres: row.get(4)?,
            styles: row.get(5)?,
            scope: row.get(11)?,
            added_at: row.get(12)?,
            tracklist_fetched: row.get(13)?,
            hunt: row.get(14)?,
            hunting_since: row.get(15)?,
            skipped_at: row.get(16)?,
            hunt_paused_at: row.get(17)?,
            library_path: row.get(18)?,
            last_filed_at: row.get(19)?,
            download_requested_at: row.get(20)?,
        })
    }

    fn into_release(
        self,
        id: ReleaseId,
        tracks: Vec<Track>,
        transfers: Vec<Transfer>,
    ) -> Result<Release, StoreError> {
        Ok(Release {
            id,
            discogs: self.discogs.map(DiscogsId),
            catalog: Catalog {
                genres: string_list(&self.genres, "releases.genres")?,
                styles: string_list(&self.styles, "releases.styles")?,
                ..self.catalog
            },
            scope: scope_from_sql(&self.scope)?,
            added_at: self.added_at.map(Timestamp),
            tracklist_fetched: self.tracklist_fetched,
            hunt: hunt_from_sql(&self.hunt, self.hunting_since)?,
            skipped_at: self.skipped_at.map(Timestamp),
            hunt_paused_at: self.hunt_paused_at.map(Timestamp),
            download_requested_at: self.download_requested_at.map(Timestamp),
            tracks,
            transfers,
            sources: Vec::new(),
            last_search: None,
            query_memory: None,
            library_folder: self.library_path,
            last_filed_at: self.last_filed_at.map(Timestamp),
        })
    }
}

fn string_list(json: &str, column: &'static str) -> Result<Vec<String>, StoreError> {
    serde_json::from_str(json).map_err(|error| StoreError::Corrupt {
        column,
        value: format!("{json} ({error})"),
    })
}

const fn hunt_to_sql(hunt: HuntState) -> (&'static str, Option<i64>) {
    match hunt {
        HuntState::NotHunted => ("not_hunted", None),
        HuntState::Hunting { since } => ("hunting", Some(since.0)),
    }
}

fn hunt_from_sql(hunt: &str, since: Option<i64>) -> Result<HuntState, StoreError> {
    match (hunt, since) {
        ("not_hunted", None) => Ok(HuntState::NotHunted),
        ("hunting", Some(since)) => Ok(HuntState::Hunting {
            since: Timestamp(since),
        }),
        (other, since) => Err(StoreError::Corrupt {
            column: "releases.hunt, releases.hunting_since",
            value: format!("{other}, {since:?}"),
        }),
    }
}

fn upsert_track(
    conn: &Connection,
    release: ReleaseId,
    ordinal: usize,
    track: &Track,
) -> Result<(), StoreError> {
    let duration_ms = track
        .duration
        .map(|duration| to_i64(duration.as_millis(), "tracks.duration_ms"))
        .transpose()?;
    let (outcome, file, path) = match &track.outcome {
        TrackOutcome::Missing => ("missing", None, None),
        TrackOutcome::Filed { file, path } => ("filed", Some(file.0), Some(path.as_str())),
    };
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, duration_ms, wanted, outcome, filed_file_id,
             query_memory, hunt_misses, hunt_next_try_at, retry_attempts, retry_next_try_at, filed_path)
         VALUES (:release_id, :position, :ordinal, :title, :duration_ms, :wanted, :outcome, :filed_file_id,
             :query_memory, :hunt_misses, :hunt_next_try_at, :retry_attempts, :retry_next_try_at,
             :filed_path)
         ON CONFLICT (release_id, position) DO UPDATE SET ordinal = excluded.ordinal, title = excluded.title,
             duration_ms = excluded.duration_ms, wanted = excluded.wanted, outcome = excluded.outcome,
             filed_file_id = excluded.filed_file_id, query_memory = excluded.query_memory,
             hunt_misses = excluded.hunt_misses, hunt_next_try_at = excluded.hunt_next_try_at,
             retry_attempts = excluded.retry_attempts, retry_next_try_at = excluded.retry_next_try_at,
             filed_path = excluded.filed_path",
        named_params! {
            ":release_id": release.0,
            ":position": track.position.0,
            ":ordinal": to_i64(ordinal, "tracks.ordinal")?,
            ":title": track.title,
            ":duration_ms": duration_ms,
            ":wanted": track.wanted,
            ":outcome": outcome,
            ":filed_file_id": file,
            ":query_memory": memory_to_sql(track.query_memory.as_ref())?,
            ":hunt_misses": track.hunt.map_or(0, |hunt| hunt.misses),
            ":hunt_next_try_at": track.hunt.map(|hunt| hunt.next_try_at.0),
            ":retry_attempts": track.retry.map_or(0, |retry| retry.attempts),
            ":retry_next_try_at": track.retry.and_then(|retry| retry.next_try_at).map(|at| at.0),
            ":filed_path": path,
        },
    )?;
    Ok(())
}

fn upsert_transfer(
    conn: &Connection,
    release: ReleaseId,
    ordinal: usize,
    transfer: &Transfer,
) -> Result<(), StoreError> {
    let state = transfer_state_name(&transfer.state);
    let (queued_since, bytes, failure) = match &transfer.state {
        TransferState::Requested | TransferState::Completed => (None, None, None),
        TransferState::QueuedAtPeer { since } => (Some(since.0), None, None),
        TransferState::InProgress { bytes } => {
            (None, Some(to_i64(*bytes, "transfers.bytes")?), None)
        }
        TransferState::Failed(reason) => (None, None, Some(failure_to_sql(*reason))),
    };
    conn.execute(
        "INSERT INTO transfers (id, release_id, position, ordinal, peer, remote_path, state, queued_since, bytes,
             failure)
         VALUES (:id, :release_id, :position, :ordinal, :peer, :remote_path, :state, :queued_since, :bytes, :failure)
         ON CONFLICT (id) DO UPDATE SET position = excluded.position, ordinal = excluded.ordinal,
             peer = excluded.peer, remote_path = excluded.remote_path, state = excluded.state,
             queued_since = excluded.queued_since, bytes = excluded.bytes, failure = excluded.failure",
        named_params! {
            ":id": transfer.id.0,
            ":release_id": release.0,
            ":position": transfer.track.0,
            ":ordinal": to_i64(ordinal, "transfers.ordinal")?,
            ":peer": transfer.peer.0,
            ":remote_path": transfer.remote_path,
            ":state": state,
            ":queued_since": queued_since,
            ":bytes": bytes,
            ":failure": failure,
        },
    )?;
    Ok(())
}

fn load_tracks(conn: &Connection, release: ReleaseId) -> Result<Vec<Track>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT position, title, duration_ms, wanted, outcome, filed_file_id, query_memory, hunt_misses,
             hunt_next_try_at, retry_attempts, retry_next_try_at, filed_path
         FROM tracks WHERE release_id = ?1 ORDER BY ordinal",
    )?;
    let mut rows = statement.query([release.0])?;
    let mut tracks = Vec::new();
    while let Some(row) = rows.next()? {
        tracks.push(track_from_row(row)?);
    }
    Ok(tracks)
}

fn track_from_row(row: &Row<'_>) -> Result<Track, StoreError> {
    let outcome: String = row.get(4)?;
    let outcome = match outcome.as_str() {
        "missing" => TrackOutcome::Missing,
        "filed" => TrackOutcome::Filed {
            file: FileId(row.get(5)?),
            path: row.get::<_, Option<String>>(11)?.unwrap_or_default(),
        },
        other => {
            return Err(StoreError::Corrupt {
                column: "tracks.outcome",
                value: other.to_owned(),
            });
        }
    };
    Ok(Track {
        position: Position(row.get(0)?),
        title: row.get(1)?,
        duration: row
            .get::<_, Option<i64>>(2)?
            .map(|ms| from_i64(ms, "tracks.duration_ms").map(Duration::from_millis))
            .transpose()?,
        wanted: row.get(3)?,
        outcome,
        query_memory: memory_from_sql(row.get(6)?, "tracks.query_memory")?,
        hunt: hunt_from_columns(row)?,
        retry: retry_from_columns(row)?,
    })
}

/// A spent budget keeps its attempt count and has no wait (10.4); no retry at all has neither.
fn retry_from_columns(row: &Row<'_>) -> Result<Option<TrackRetry>, StoreError> {
    let attempts: i64 = row.get(9)?;
    let next_try_at = row.get::<_, Option<i64>>(10)?.map(Timestamp);
    if next_try_at.is_none() && attempts == 0 {
        return Ok(None);
    }
    Ok(Some(TrackRetry {
        attempts: u32::try_from(attempts).map_err(|_| StoreError::Corrupt {
            column: "tracks.retry_attempts",
            value: attempts.to_string(),
        })?,
        next_try_at,
    }))
}

/// `hunt_next_try_at` says whether the track waits at all; `hunt_misses` alone is a count with no meaning.
fn hunt_from_columns(row: &Row<'_>) -> Result<Option<TrackHunt>, StoreError> {
    let Some(at) = row.get::<_, Option<i64>>(8)? else {
        return Ok(None);
    };
    let misses: i64 = row.get(7)?;
    Ok(Some(TrackHunt {
        misses: u32::try_from(misses).map_err(|_| StoreError::Corrupt {
            column: "tracks.hunt_misses",
            value: misses.to_string(),
        })?,
        next_try_at: Timestamp(at),
    }))
}

fn load_transfers(conn: &Connection, release: ReleaseId) -> Result<Vec<Transfer>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT id, position, peer, state, queued_since, bytes, failure, remote_path
         FROM transfers WHERE release_id = ?1 ORDER BY ordinal",
    )?;
    let mut rows = statement.query([release.0])?;
    let mut transfers = Vec::new();
    while let Some(row) = rows.next()? {
        transfers.push(transfer_from_row(row)?);
    }
    Ok(transfers)
}

fn transfer_from_row(row: &Row<'_>) -> Result<Transfer, StoreError> {
    let state = transfer_state_from_columns(
        &row.get::<_, String>(3)?,
        row.get(4)?,
        row.get(5)?,
        row.get(6)?,
    )?;
    Ok(Transfer {
        id: TransferId(row.get(0)?),
        track: Position(row.get(1)?),
        peer: PeerName(row.get(2)?),
        remote_path: row.get(7)?,
        state,
    })
}

fn transfer_state_from_columns(
    state: &str,
    queued_since: Option<i64>,
    bytes: Option<i64>,
    failure: Option<String>,
) -> Result<TransferState, StoreError> {
    match state {
        "requested" => Ok(TransferState::Requested),
        "queued_at_peer" => Ok(TransferState::QueuedAtPeer {
            since: Timestamp(queued_since.ok_or(StoreError::Corrupt {
                column: "transfers.queued_since",
                value: "missing for queued_at_peer".into(),
            })?),
        }),
        "in_progress" => Ok(TransferState::InProgress {
            bytes: from_i64(
                bytes.ok_or(StoreError::Corrupt {
                    column: "transfers.bytes",
                    value: "missing for in_progress".into(),
                })?,
                "transfers.bytes",
            )?,
        }),
        "completed" => Ok(TransferState::Completed),
        "failed" => Ok(TransferState::Failed(failure_from_sql(&failure.ok_or(
            StoreError::Corrupt {
                column: "transfers.failure",
                value: "missing for failed".into(),
            },
        )?)?)),
        other => Err(StoreError::Corrupt {
            column: "transfers.state",
            value: other.to_owned(),
        }),
    }
}

/// The next library file id: tracks store their filed copy only, and ids are unique across releases.
///
/// The imported releases all carry it at 0 — the old app never had a file id — so the maximum alone would hand the
/// same id to the first download that lands. A store that was imported is seeded from its row count instead.
pub(crate) fn next_file_id(conn: &Connection) -> Result<FileId, StoreError> {
    let max: Option<i64> = conn.query_row("SELECT MAX(filed_file_id) FROM tracks", [], |row| {
        row.get(0)
    })?;
    let count: i64 = conn.query_row("SELECT COUNT(*) FROM tracks", [], |row| row.get(0))?;
    let next = max.map_or(0, |max| max.max(count)) + 1;
    Ok(FileId(next))
}

#[cfg(test)]
mod next_file_id_tests {
    use super::next_file_id;
    use crate::store::open_in_memory;

    #[test]
    fn an_imported_store_does_not_hand_out_the_same_id_twice() {
        let conn = open_in_memory().unwrap();
        // Every imported track carries id 0: the old app never had a file id. The first download must not take 1.
        conn.execute_batch(
            "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt,
                 track_count, wanted_count, filed_count, wanted_missing_count, active_transfer_count,
                 source_count, status)
             VALUES (1, 'Forme', 'Pulse Fiction', '[]', '[]', 'collection', 1, 'not_hunted',
                 2, 2, 2, 0, 0, 0, 'complete');
             INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome, filed_file_id)
                 VALUES (1, 'A1', 1, 'Pulse', 1, 'filed', 0), (1, 'A2', 2, 'Morfe', 1, 'filed', 0);",
        )
        .unwrap();
        assert_eq!(next_file_id(&conn).unwrap().0, 3);
    }
}
