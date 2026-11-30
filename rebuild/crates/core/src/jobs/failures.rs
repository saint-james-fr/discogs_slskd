//! The durable record of jobs that gave up. The `jobs` table is the live monitor (and rotates); this table is what a
//! release page can still show after the monitor is cleared, down to the track and the reason.

use domain::{JobPayload, Position, ReleaseId, Timestamp};
use rusqlite::{Connection, OptionalExtension, params};

use super::JobId;
use crate::store::StoreError;

/// How many failures a release page shows. Enough to see a pattern, small enough to read.
pub const RELEASE_LIMIT: u32 = 50;

/// The Jobs monitor keeps the 100 most recent failed rows. Older rows leave it; their durable copy is already in
/// `job_failures`, so the release page still knows what happened.
const KEEP_ROWS: i64 = 100;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobFailure {
    /// The track the job was about, when it named one.
    pub track: Option<Position>,
    pub kind: String,
    pub origin: String,
    pub attempts: u32,
    pub reason: String,
    pub at: Timestamp,
}

/// Copies a job that just became failed into the durable log. Reads the row rather than taking the fields, so every
/// failure path (permanent error, exhausted retries, unreadable payload) records the same facts.
pub(crate) fn record(conn: &Connection, id: JobId, now: Timestamp) -> Result<(), StoreError> {
    let row = conn
        .query_row(
            "SELECT CASE WHEN EXISTS (SELECT 1 FROM releases r WHERE r.id = j.release_id)
                         THEN j.release_id ELSE NULL END,
                    j.kind, j.origin, j.payload, j.attempts,
                    COALESCE(j.last_error, 'the job gave up before recording why')
             FROM jobs j WHERE j.id = ?1 AND j.state = 'failed'",
            [id.0],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, i64>(4)?,
                    row.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((release, kind, origin, payload, attempts, reason)) = row else {
        return Ok(());
    };
    let track = serde_json::from_str::<JobPayload>(&payload)
        .ok()
        .as_ref()
        .and_then(track_of);
    conn.execute(
        "INSERT INTO job_failures (release_id, track, kind, origin, attempts, reason, at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            release,
            track.map(|position| position.0),
            kind,
            origin,
            attempts,
            reason,
            now.0,
        ],
    )?;
    Ok(())
}

/// Drops all but the 100 most recent failed rows from the monitor. `job_failures` is never touched: rotating the
/// monitor is not forgetting what happened to a release.
pub(crate) fn prune(conn: &Connection) -> Result<u32, StoreError> {
    let removed = conn.execute(
        "DELETE FROM jobs WHERE state = 'failed' AND id NOT IN (
            SELECT id FROM jobs WHERE state = 'failed'
            ORDER BY COALESCE(last_attempt_at, 0) DESC, id DESC LIMIT ?1
         )",
        [KEEP_ROWS],
    )?;
    Ok(u32::try_from(removed).unwrap_or(u32::MAX))
}

/// The most recent failures for one release, newest first.
pub fn for_release(
    conn: &Connection,
    release: ReleaseId,
    limit: u32,
) -> Result<Vec<JobFailure>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT track, kind, origin, attempts, reason, at FROM job_failures
         WHERE release_id = ?1 ORDER BY at DESC, id DESC LIMIT ?2",
    )?;
    let rows = statement
        .query_map((release.0, i64::from(limit)), |row| {
            Ok(JobFailure {
                track: row.get::<_, Option<String>>(0)?.map(Position),
                kind: row.get(1)?,
                origin: row.get(2)?,
                attempts: u32::try_from(row.get::<_, i64>(3)?).unwrap_or(u32::MAX),
                reason: row.get(4)?,
                at: Timestamp(row.get(5)?),
            })
        })?
        .collect::<Result<_, _>>()?;
    Ok(rows)
}

/// Which track a payload names, when it names exactly one. Release-wide work has none.
fn track_of(payload: &JobPayload) -> Option<Position> {
    match payload {
        JobPayload::TrackSearch { track, .. } => Some(track.clone()),
        JobPayload::FileTrack { position, .. } => Some(position.clone()),
        // A transfer id is `release:position` (see `domain::acquire`).
        JobPayload::RequestTransfers { transfer, .. } => transfer
            .0
            .split_once(':')
            .map(|(_, position)| Position(position.to_owned())),
        JobPayload::FetchRelease { .. }
        | JobPayload::ReleaseSearch { .. }
        | JobPayload::CancelTransfers { .. }
        | JobPayload::CoverArt { .. }
        | JobPayload::DiscogsSync { .. } => None,
    }
}
