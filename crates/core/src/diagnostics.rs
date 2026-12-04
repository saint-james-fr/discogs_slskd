//! The live Diagnostics read model (M6-U5, draft 09): what the app is doing *right now*, and what it has been doing,
//! newest first.
//!
//! Two honest departures from the draft, both because the thing it depicts does not exist here:
//!
//! - **No batches.** The draft shows "batches by wave" with a cancel per batch, because today's app sends a hunt as
//!   waves of 25. This rebuild has no batch: a filter hunt enqueues one job per release and the queue's own slot limits
//!   do the wave-shaping. Inventing a batch table to draw a picture of one would be building the diagram rather than the
//!   thing. The counters below report the queue as it actually is.
//! - **No new activity table.** `release_history` already records every change to every release, with a timestamp and a
//!   typed entry. It is the record the draft's "What happened" column wants; a second log would be a second truth.
//!
//! What this gives the page: the counter line from the draft's header, the two search slots, and the feed with its area
//! and level filters.

use domain::{History, ReleaseId, Scope, Timestamp};
use rusqlite::Connection;

use crate::store::StoreError;

/// The line across the top: everything the app is doing, at one instant.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Activity {
    /// Searches running now (the queue allows two at a time).
    pub searching: u32,
    /// Searches waiting for a slot, the engine, or a retry.
    pub waiting: u32,
    /// Transfers in progress.
    pub downloading: u32,
    /// Transfers queued at a peer.
    pub queued_at_peer: u32,
    /// Transfers that failed in the last hour, which is the "stopped recently" the draft shows.
    pub stopped_last_hour: u32,
    /// Peers currently being skipped, offline or refusing non-sharers.
    pub peers_skipped: u32,
}

/// One search slot, as the draft's "Searching right now" shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchSlot {
    pub release: ReleaseId,
    pub artist: String,
    pub title: String,
    /// Which track the search is for, when it is one.
    pub track: Option<String>,
}

/// Which part of the app an entry came from, for the feed's filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Area {
    Search,
    Download,
    Library,
    Collection,
}

/// How loud an entry is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Level {
    Info,
    Warn,
    Error,
}

/// One line of "What happened".
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub at: Timestamp,
    pub release: ReleaseId,
    pub artist: String,
    pub title: String,
    pub area: Area,
    pub level: Level,
    pub text: String,
}

/// The counters, from the queue and the peer tables. One read.
pub fn activity(conn: &Connection, now: Timestamp) -> Result<Activity, StoreError> {
    let (searching, waiting) = conn.query_row(
        "SELECT
            COALESCE(SUM(state = 'running'), 0),
            COALESCE(SUM(state = 'queued'), 0)
         FROM jobs WHERE slot_group = 'search'",
        [],
        |row| Ok((count(row.get(0)?), count(row.get(1)?))),
    )?;
    let (downloading, queued_at_peer) = conn.query_row(
        "SELECT
            COALESCE(SUM(state = 'in_progress'), 0),
            COALESCE(SUM(state = 'queued_at_peer'), 0)
         FROM transfers",
        [],
        |row| Ok((count(row.get(0)?), count(row.get(1)?))),
    )?;
    // "Stopped in the last hour": a transfer that failed and has not been replaced. The transfers table keeps only live
    // rows (`decide` removes a transfer when it fails over), so the count comes from the history instead.
    let hour_ago = now.0.saturating_sub(3_600_000);
    let stopped_last_hour: i64 = conn.query_row(
        "SELECT COUNT(*) FROM release_history WHERE at >= ?1 AND entry LIKE '%transfer_failed%'",
        [hour_ago],
        |row| row.get(0),
    )?;
    let peers_skipped = count(conn.query_row(
        "SELECT
            (SELECT COUNT(*) FROM peer_offline_skips WHERE accrued_ms < window_ms)
          + (SELECT COUNT(*) FROM peer_non_sharer WHERE until > ?1)",
        [now.0],
        |row| row.get(0),
    )?);
    Ok(Activity {
        searching,
        waiting,
        downloading,
        queued_at_peer,
        stopped_last_hour: count(stopped_last_hour),
        peers_skipped,
    })
}

/// The searches running right now, so the page can name them.
pub fn search_slots(conn: &Connection) -> Result<Vec<SearchSlot>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT j.release_id, r.artist, r.title, j.payload
         FROM jobs j JOIN releases r ON r.id = j.release_id
         WHERE j.slot_group = 'search' AND j.state = 'running'
         ORDER BY j.priority, j.id",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                ReleaseId(row.get(0)?),
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(release, artist, title, payload)| SearchSlot {
            release,
            artist,
            title,
            track: track_of(&payload),
        })
        .collect())
}

/// The track a job's payload names, when it is a track search.
///
/// Deserialized into the domain's own `JobPayload` rather than picked out of untyped JSON: the rule that only the
/// network adapters see `serde_json::Value` exists so a payload that changes shape fails here, on the enum, instead of
/// quietly returning `None`.
fn track_of(payload: &str) -> Option<String> {
    match serde_json::from_str::<domain::JobPayload>(payload).ok()? {
        domain::JobPayload::TrackSearch { track, .. } => Some(track.0),
        // Listed so a new payload has to answer here.
        domain::JobPayload::FetchRelease { .. }
        | domain::JobPayload::ReleaseSearch { .. }
        | domain::JobPayload::CancelTransfers { .. }
        | domain::JobPayload::RequestTransfers { .. }
        | domain::JobPayload::CoverArt { .. }
        | domain::JobPayload::FileTrack { .. }
        | domain::JobPayload::DiscogsSync { .. } => None,
    }
}

/// What happened, newest first, under the filters the page offers.
pub fn entries(
    conn: &Connection,
    areas: &[Area],
    min_level: Option<Level>,
    limit: u32,
) -> Result<Vec<Entry>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT h.at, h.release_id, r.artist, r.title, h.entry
         FROM release_history h JOIN releases r ON r.id = h.release_id
         ORDER BY h.at DESC, h.id DESC LIMIT ?1",
    )?;
    let rows = statement
        .query_map([limit.min(1_000)], |row| {
            Ok((
                Timestamp(row.get(0)?),
                ReleaseId(row.get(1)?),
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut entries = Vec::new();
    for (at, release, artist, title, raw) in rows {
        let Ok(entry) = serde_json::from_str::<History>(&raw) else {
            continue;
        };
        let (area, level, text) = describe(&entry);
        if !areas.is_empty() && !areas.contains(&area) {
            continue;
        }
        if min_level.is_some_and(|min| level < min) {
            continue;
        }
        entries.push(Entry {
            at,
            release,
            artist,
            title,
            area,
            level,
            text,
        });
    }
    Ok(entries)
}

/// An entry's area, how loud it is, and its words.
fn describe(entry: &History) -> (Area, Level, String) {
    match entry {
        History::Searched {
            track,
            query,
            found,
            ..
        } => (
            Area::Search,
            // A search that found nothing is worth a warning: it is what sends a track back to wait.
            if *found == 0 {
                Level::Warn
            } else {
                Level::Info
            },
            match track {
                Some(position) => {
                    format!("Searched {:?} for {:?}: {found} found", position.0, query)
                }
                None => format!("Searched the release for {query:?}: {found} found"),
            },
        ),
        History::DownloadQueued { peer } => (
            Area::Download,
            Level::Info,
            format!("Queued a download from {}", peer.0),
        ),
        History::FailedOver { position, from, to } => (
            Area::Download,
            Level::Warn,
            format!("Track {} moved from {} to {}", position.0, from.0, to.0),
        ),
        History::TrackFiled { position } => (
            Area::Library,
            Level::Info,
            format!("Filed track {}", position.0),
        ),
        History::TrackRepathed { position } => (
            Area::Library,
            Level::Info,
            format!("Renamed track {}'s file", position.0),
        ),
        History::StaleFileCleared { position } => (
            Area::Library,
            Level::Info,
            format!("Cleared stale filed path for track {}", position.0),
        ),
        History::TrackRemoved { position, file } => (
            Area::Library,
            Level::Info,
            if *file {
                format!("Removed track {} and deleted its file", position.0)
            } else {
                format!("Removed track {} from the release", position.0)
            },
        ),
        History::FiledFilesDeleted { positions } => (
            Area::Library,
            Level::Info,
            format!("Deleted the filed file(s) for {}", positions.len()),
        ),
        History::HuntStarted => (Area::Search, Level::Info, "Started hunting".to_owned()),
        History::HuntEnded => (Area::Search, Level::Info, "Nothing left to hunt".to_owned()),
        History::HuntStopped => (
            Area::Search,
            Level::Info,
            "The user stopped the hunt".to_owned(),
        ),
        History::Skipped => (
            Area::Collection,
            Level::Info,
            "The user skipped the release".to_owned(),
        ),
        History::TransfersCancelled => (
            Area::Download,
            Level::Warn,
            "The user cancelled the downloads".to_owned(),
        ),
        History::TransferFailed { position, peer } => (
            Area::Download,
            Level::Error,
            format!(
                "Track {} failed at {} and no other source could take it",
                position.0, peer.0
            ),
        ),
        History::RetriesExhausted { position } => (
            Area::Download,
            Level::Error,
            format!(
                "Every retry for track {} is spent; searched again",
                position.0
            ),
        ),
        History::Listed { scope } => (
            Area::Collection,
            Level::Info,
            match scope {
                Scope::Collection => "Listed from the collection",
                Scope::Wantlist => "Listed from the wantlist",
                Scope::Other => "Kept as an Other release",
            }
            .to_owned(),
        ),
        History::TracklistFetched { added, removed } => (
            Area::Collection,
            Level::Info,
            format!(
                "Tracklist fetched: {} added, {} removed",
                added.len(),
                removed.len()
            ),
        ),
        History::CatalogChanged => (
            Area::Collection,
            Level::Info,
            "Discogs changed the release".to_owned(),
        ),
        History::TrackWantedChanged { position, wanted } => (
            Area::Collection,
            Level::Info,
            format!(
                "Track {} is {} wanted",
                position.0,
                if *wanted { "now" } else { "no longer" }
            ),
        ),
        History::SearchForced { position } => (
            Area::Search,
            Level::Info,
            format!("Searched the release again for track {}", position.0),
        ),
        History::Compacted { attempts, line } => (
            Area::Search,
            Level::Info,
            format!("{attempts} older attempts, latest: {line}"),
        ),
    }
}

fn count(value: i64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}
