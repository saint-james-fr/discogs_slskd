use std::collections::HashMap;
use std::time::Duration;

use domain::{
    DiscogsId, FileId, HuntState, PeerName, Position, Release, ReleaseId, Timestamp, Track,
    TrackOutcome, Transfer, TransferId, TransferState,
};
use rusqlite::{Connection, OptionalExtension, Row, named_params};

use super::columns::{
    failure_from_sql, failure_to_sql, from_i64, needs_you_from_sql, needs_you_to_sql,
    scope_from_sql, scope_to_sql, to_i64,
};
use crate::store::StoreError;

pub fn load_release(conn: &Connection, id: ReleaseId) -> Result<Option<Release>, StoreError> {
    let header = conn
        .query_row(
            "SELECT discogs_id, artist, title, scope, hunt, hunting_since FROM releases WHERE id = ?1",
            [id.0],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, String>(3)?,
                    row.get::<_, String>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                ))
            },
        )
        .optional()?;
    let Some((discogs, artist, title, scope, hunt, hunting_since)) = header else {
        return Ok(None);
    };

    Ok(Some(Release {
        id,
        discogs: discogs.map(DiscogsId),
        artist,
        title,
        scope: scope_from_sql(&scope)?,
        hunt: hunt_from_sql(&hunt, hunting_since)?,
        tracks: load_tracks(conn, id)?,
        transfers: load_transfers(conn, id)?,
    }))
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
    Ok(())
}

fn save_header(
    conn: &Connection,
    before: Option<&Release>,
    after: &Release,
) -> Result<(), StoreError> {
    let (hunt, hunting_since) = hunt_to_sql(after.hunt);
    let params = named_params! {
        ":id": after.id.0,
        ":discogs_id": after.discogs.map(|id| id.0),
        ":artist": after.artist,
        ":title": after.title,
        ":scope": scope_to_sql(after.scope),
        ":hunt": hunt,
        ":hunting_since": hunting_since,
    };
    match before {
        None => {
            conn.execute(
                "INSERT INTO releases (id, discogs_id, artist, title, scope, hunt, hunting_since)
                 VALUES (:id, :discogs_id, :artist, :title, :scope, :hunt, :hunting_since)",
                params,
            )?;
        }
        Some(old) if header_differs(old, after) => {
            conn.execute(
                "UPDATE releases SET discogs_id = :discogs_id, artist = :artist, title = :title, scope = :scope,
                     hunt = :hunt, hunting_since = :hunting_since
                 WHERE id = :id",
                params,
            )?;
        }
        Some(_) => {}
    }
    Ok(())
}

fn header_differs(a: &Release, b: &Release) -> bool {
    a.discogs != b.discogs
        || a.artist != b.artist
        || a.title != b.title
        || a.scope != b.scope
        || a.hunt != b.hunt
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
        (other, _) => Err(StoreError::Corrupt {
            column: "releases.hunt",
            value: other.to_owned(),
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
    let (outcome, attempts, next_try_at, needs_you, file) = match &track.outcome {
        TrackOutcome::Missing {
            attempts,
            next_try_at,
            needs_you,
        } => (
            "missing",
            i64::from(*attempts),
            next_try_at.map(|at| at.0),
            needs_you.map(needs_you_to_sql),
            None,
        ),
        TrackOutcome::Filed { file } => ("filed", 0, None, None, Some(file.0)),
    };
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, duration_ms, wanted, outcome, attempts,
             next_try_at, needs_you, filed_file_id)
         VALUES (:release_id, :position, :ordinal, :title, :duration_ms, :wanted, :outcome, :attempts,
             :next_try_at, :needs_you, :filed_file_id)
         ON CONFLICT (release_id, position) DO UPDATE SET ordinal = excluded.ordinal, title = excluded.title,
             duration_ms = excluded.duration_ms, wanted = excluded.wanted, outcome = excluded.outcome,
             attempts = excluded.attempts, next_try_at = excluded.next_try_at, needs_you = excluded.needs_you,
             filed_file_id = excluded.filed_file_id",
        named_params! {
            ":release_id": release.0,
            ":position": track.position.0,
            ":ordinal": to_i64(ordinal, "tracks.ordinal")?,
            ":title": track.title,
            ":duration_ms": duration_ms,
            ":wanted": track.wanted,
            ":outcome": outcome,
            ":attempts": attempts,
            ":next_try_at": next_try_at,
            ":needs_you": needs_you,
            ":filed_file_id": file,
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
    let (state, queued_since, bytes, failure) = match &transfer.state {
        TransferState::Requested => ("requested", None, None, None),
        TransferState::QueuedAtPeer { since } => ("queued_at_peer", Some(since.0), None, None),
        TransferState::InProgress { bytes } => (
            "in_progress",
            None,
            Some(to_i64(*bytes, "transfers.bytes")?),
            None,
        ),
        TransferState::Completed => ("completed", None, None, None),
        TransferState::Failed(reason) => ("failed", None, None, Some(failure_to_sql(*reason))),
    };
    conn.execute(
        "INSERT INTO transfers (id, release_id, position, ordinal, peer, state, queued_since, bytes, failure)
         VALUES (:id, :release_id, :position, :ordinal, :peer, :state, :queued_since, :bytes, :failure)
         ON CONFLICT (id) DO UPDATE SET position = excluded.position, ordinal = excluded.ordinal,
             peer = excluded.peer, state = excluded.state, queued_since = excluded.queued_since,
             bytes = excluded.bytes, failure = excluded.failure",
        named_params! {
            ":id": transfer.id.0,
            ":release_id": release.0,
            ":position": transfer.track.0,
            ":ordinal": to_i64(ordinal, "transfers.ordinal")?,
            ":peer": transfer.peer.0,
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
        "SELECT position, title, duration_ms, wanted, outcome, attempts, next_try_at, needs_you, filed_file_id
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
        "missing" => TrackOutcome::Missing {
            attempts: from_i64(row.get(5)?, "tracks.attempts")?,
            next_try_at: row.get::<_, Option<i64>>(6)?.map(Timestamp),
            needs_you: row
                .get::<_, Option<String>>(7)?
                .as_deref()
                .map(needs_you_from_sql)
                .transpose()?,
        },
        "filed" => TrackOutcome::Filed {
            file: FileId(row.get(8)?),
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
    })
}

fn load_transfers(conn: &Connection, release: ReleaseId) -> Result<Vec<Transfer>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT id, position, peer, state, queued_since, bytes, failure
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
    let state: String = row.get(3)?;
    let state = match state.as_str() {
        "requested" => TransferState::Requested,
        "queued_at_peer" => TransferState::QueuedAtPeer {
            since: Timestamp(row.get(4)?),
        },
        "in_progress" => TransferState::InProgress {
            bytes: from_i64(row.get(5)?, "transfers.bytes")?,
        },
        "completed" => TransferState::Completed,
        "failed" => TransferState::Failed(failure_from_sql(&row.get::<_, String>(6)?)?),
        other => {
            return Err(StoreError::Corrupt {
                column: "transfers.state",
                value: other.to_owned(),
            });
        }
    };
    Ok(Transfer {
        id: TransferId(row.get(0)?),
        track: Position(row.get(1)?),
        peer: PeerName(row.get(2)?),
        state,
    })
}
