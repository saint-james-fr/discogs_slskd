use std::time::Duration;

use domain::{JobPayload, Timestamp};
use rusqlite::{Connection, OptionalExtension, named_params};

use super::kinds::meta;
use super::{ClaimedJob, JobError, JobId, Origin};
use crate::store::StoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Claim {
    Job(ClaimedJob),
    /// Nothing may run now. `next_due` is when that can change without anyone enqueuing or finishing a job:
    /// the next `run_after` in the future, or the next lease to expire.
    Idle {
        next_due: Option<Timestamp>,
    },
}

const fn origin_to_sql(origin: Origin) -> (&'static str, i64) {
    match origin {
        Origin::User => ("user", 0),
        Origin::Auto => ("auto", 1),
        Origin::Background => ("background", 2),
    }
}

fn origin_from_sql(text: &str) -> Result<Origin, StoreError> {
    match text {
        "user" => Ok(Origin::User),
        "auto" => Ok(Origin::Auto),
        "background" => Ok(Origin::Background),
        other => Err(StoreError::Corrupt {
            column: "jobs.origin",
            value: other.to_owned(),
        }),
    }
}

/// Adds a job. Returns `None` when the same work (same dedupe key) is already queued or running.
pub fn enqueue(
    conn: &Connection,
    payload: &JobPayload,
    origin: Origin,
    run_after: Timestamp,
) -> Result<Option<JobId>, StoreError> {
    let meta = meta(payload);
    let (origin, priority) = origin_to_sql(origin);
    let id = conn
        .query_row(
            "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, slot_limit, serial_key,
                 dedupe_key, state, run_after, max_attempts)
             VALUES (:kind, :release_id, :payload, :origin, :priority, :slot_group, :slot_limit, :serial_key,
                 :dedupe_key, 'queued', :run_after, :max_attempts)
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'failed' DO NOTHING
             RETURNING id",
            named_params! {
                ":kind": meta.kind,
                ":release_id": payload.release().0,
                ":payload": serde_json::to_string(payload)?,
                ":origin": origin,
                ":priority": priority,
                ":slot_group": meta.slot_group,
                ":slot_limit": meta.slot_limit,
                ":serial_key": meta.serial_key,
                ":dedupe_key": meta.dedupe_key,
                ":run_after": run_after.0,
                ":max_attempts": meta.max_attempts,
            },
            |row| row.get(0),
        )
        .optional()?;
    Ok(id.map(JobId))
}

/// Running jobs whose lease ran out (the app crashed or quit mid-job) go back to the queue, or fail once
/// they have used every attempt. This is all of crash recovery.
pub fn requeue_expired(conn: &Connection, now: Timestamp) -> Result<usize, StoreError> {
    let changed = conn.execute(
        "UPDATE jobs
         SET state = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
             last_error = CASE WHEN attempts >= max_attempts THEN 'lease expired on the last attempt'
                          ELSE last_error END,
             lease_until = NULL
         WHERE state = 'running' AND lease_until <= ?1",
        [now.0],
    )?;
    Ok(changed)
}

/// Claims the next job that may run now. Every scheduling rule is a clause here: due, not blocked by a
/// running job with the same serial key, a free slot in its group, the schedule window for non-user work,
/// then user before auto before background, oldest first.
pub fn claim(
    conn: &Connection,
    now: Timestamp,
    lease: Duration,
    window_open: bool,
) -> Result<Claim, StoreError> {
    requeue_expired(conn, now)?;
    let mut statement = conn.prepare_cached(
        "UPDATE jobs SET state = 'running', lease_until = :lease_until, attempts = attempts + 1
         WHERE id = (
             SELECT j.id FROM jobs j
             WHERE j.state = 'queued'
               AND j.run_after <= :now
               AND (j.origin = 'user' OR :window_open)
               AND (j.serial_key IS NULL OR NOT EXISTS (
                   SELECT 1 FROM jobs r WHERE r.state = 'running' AND r.serial_key = j.serial_key))
               AND (SELECT count(*) FROM jobs r WHERE r.state = 'running' AND r.slot_group = j.slot_group)
                   < j.slot_limit
             ORDER BY j.priority, j.run_after, j.id
             LIMIT 1)
         RETURNING id, payload, origin, attempts",
    )?;
    loop {
        let claimed = statement
            .query_row(
                named_params! {
                    ":now": now.0,
                    ":lease_until": now.plus(lease).0,
                    ":window_open": window_open,
                },
                |row| {
                    Ok((
                        JobId(row.get(0)?),
                        row.get::<_, String>(1)?,
                        row.get::<_, String>(2)?,
                        row.get::<_, i64>(3)?,
                    ))
                },
            )
            .optional()?;
        let Some((id, payload, origin, attempts)) = claimed else {
            return Ok(Claim::Idle {
                next_due: next_due(conn, now)?,
            });
        };
        match serde_json::from_str::<JobPayload>(&payload) {
            Ok(payload) => {
                return Ok(Claim::Job(ClaimedJob {
                    id,
                    payload,
                    origin: origin_from_sql(&origin)?,
                    attempt: u32::try_from(attempts).unwrap_or(u32::MAX),
                }));
            }
            Err(error) => fail(conn, id, &format!("unreadable payload: {error}"))?,
        }
    }
}

/// Records how a claimed job ended: done jobs are deleted, retries are rescheduled until `max_attempts`.
pub fn finish(
    conn: &Connection,
    id: JobId,
    outcome: Result<(), JobError>,
    now: Timestamp,
) -> Result<(), StoreError> {
    match outcome {
        Ok(()) => {
            conn.execute(
                "DELETE FROM jobs WHERE id = ?1 AND state = 'running'",
                [id.0],
            )?;
        }
        Err(JobError::Retry { after, reason }) => {
            conn.execute(
                "UPDATE jobs
                 SET state = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
                     run_after = :run_after, lease_until = NULL, last_error = :reason
                 WHERE id = :id AND state = 'running'",
                named_params! { ":id": id.0, ":run_after": now.plus(after).0, ":reason": reason },
            )?;
        }
        Err(JobError::Permanent(reason)) => fail(conn, id, &reason)?,
    }
    Ok(())
}

fn fail(conn: &Connection, id: JobId, reason: &str) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE jobs SET state = 'failed', lease_until = NULL, last_error = ?2 WHERE id = ?1",
        (id.0, reason),
    )?;
    Ok(())
}

fn next_due(conn: &Connection, now: Timestamp) -> Result<Option<Timestamp>, StoreError> {
    let due: Option<i64> = conn.query_row(
        "SELECT min(at) FROM (
             SELECT min(run_after) AS at FROM jobs WHERE state = 'queued' AND run_after > ?1
             UNION ALL
             SELECT min(lease_until) FROM jobs WHERE state = 'running')",
        [now.0],
        |row| row.get(0),
    )?;
    Ok(due.map(Timestamp))
}
