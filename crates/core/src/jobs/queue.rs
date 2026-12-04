#![cfg_attr(
    not(any(debug_assertions, feature = "testing")),
    expect(
        unreachable_pub,
        reason = "pub so `dss_core::testing` can re-export it"
    )
)]

use std::sync::LazyLock;
use std::time::Duration;

use domain::{JobPayload, Timestamp};
use rusqlite::{Connection, OptionalExtension, named_params};

use super::kinds::{SLOT_GROUPS, meta};
use super::{ClaimedJob, JobError, JobId, Origin};
use crate::store::{StoreError, text_column};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Claim {
    Job(ClaimedJob),
    /// Nothing may run now. `next_due` is when that can change without anyone enqueuing or finishing a job:
    /// the next `run_after` in the future, or the next lease to expire. The schedule window's next opening
    /// is not included yet (S11 lands in M4).
    Idle {
        next_due: Option<Timestamp>,
    },
}

text_column!(origin_to_sql, origin_from_sql, "jobs.origin", Origin {
    User => "user",
    Auto => "auto",
    Background => "background",
});

const fn priority(origin: Origin) -> i64 {
    match origin {
        Origin::User => 0,
        Origin::Auto => 1,
        Origin::Background => 2,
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
    let encoded = serde_json::to_value(payload)?;
    let kind = encoded["kind"].as_str().unwrap_or_default().to_owned();
    let id = conn
        .query_row(
            "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, serial_key, dedupe_key,
                 state, run_after, max_attempts)
             VALUES (:kind, :release_id, :payload, :origin, :priority, :slot_group, :serial_key, :dedupe_key,
                 'queued', :run_after, :max_attempts)
             ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'failed' DO NOTHING
             RETURNING id",
            named_params! {
                ":kind": kind,
                ":release_id": payload.release().map(|release| release.0),
                ":payload": encoded.to_string(),
                ":origin": origin_to_sql(origin),
                ":priority": priority(origin),
                ":slot_group": meta.slot_group,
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

/// Transfers whose request job is queued or running. Their release already shows them `Requested`, but slskd has
/// not seen them yet: the transfer monitor must not count that as a transfer slskd forgot.
pub(crate) fn pending_request_transfers(
    conn: &Connection,
) -> Result<std::collections::HashSet<(domain::TransferId, domain::PeerName)>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT payload FROM jobs WHERE kind = 'request_transfers' AND state IN ('queued', 'running')",
    )?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    let mut pending = std::collections::HashSet::new();
    for payload in rows {
        let payload: JobPayload = serde_json::from_str(&payload?)?;
        if let JobPayload::RequestTransfers { transfer, peer, .. } = payload {
            pending.insert((transfer, peer));
        }
    }
    Ok(pending)
}

/// Removes a queued copy of the job. A running copy finishes; `decide` ignores a result nobody waits for any more.
/// Returns whether a job was removed.
pub(crate) fn withdraw(conn: &Connection, payload: &JobPayload) -> Result<bool, StoreError> {
    let removed = match meta(payload).dedupe_key {
        Some(key) => conn
            .prepare_cached("DELETE FROM jobs WHERE dedupe_key = ?1 AND state = 'queued'")?
            .execute([key])?,
        None => conn
            .prepare_cached("DELETE FROM jobs WHERE payload = ?1 AND state = 'queued'")?
            .execute([serde_json::to_value(payload)?.to_string()])?,
    };
    Ok(removed > 0)
}

/// Running jobs whose lease ran out (the app crashed, or a runner stopped renewing) go back to the queue,
/// or fail once they have used every attempt. This is all of crash recovery.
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

/// What may start now besides each job's own rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Gates {
    /// The automation window is open now (S11). User work ignores it.
    pub window_open: bool,
    /// slskd answers and is logged in to Soulseek: search and transfer jobs may start.
    pub engine_ready: bool,
}

impl Gates {
    pub const OPEN: Self = Self {
        window_open: true,
        engine_ready: true,
    };
}

/// The automation window as the store sees it: open or closed now, and when it next opens (so a closed window
/// makes the runner sleep to the opening instead of polling).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Window {
    pub open: bool,
    pub opens_at: Option<Timestamp>,
}

impl Window {
    /// No schedule: automation always runs.
    pub const ALWAYS_OPEN: Self = Self {
        open: true,
        opens_at: None,
    };

    pub const fn gates(self, engine_ready: bool) -> Gates {
        Gates {
            window_open: self.open,
            engine_ready,
        }
    }
}

static CLAIM: LazyLock<String> = LazyLock::new(|| {
    let slots = SLOT_GROUPS
        .iter()
        .map(|slot| {
            format!(
                "('{}', {}, {}, {})",
                slot.name,
                slot.limit,
                i32::from(slot.needs_engine),
                i32::from(slot.scheduled)
            )
        })
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        "WITH slots (slot_group, slot_limit, needs_engine, scheduled) AS (VALUES {slots})
         UPDATE jobs SET state = 'running', lease_until = :lease_until, attempts = attempts + 1,
             last_attempt_at = :now
         WHERE id = (
             SELECT j.id FROM jobs j JOIN slots s ON s.slot_group = j.slot_group
             WHERE j.state = 'queued'
               AND j.run_after <= :now
               AND (j.origin = 'user' OR s.scheduled = 0 OR :window_open)
               AND (s.needs_engine = 0 OR :engine_ready)
               AND (j.serial_key IS NULL OR NOT EXISTS (
                   SELECT 1 FROM jobs r WHERE r.state = 'running' AND r.serial_key = j.serial_key))
               AND (SELECT count(*) FROM jobs r WHERE r.state = 'running' AND r.slot_group = j.slot_group)
                   < s.slot_limit
             ORDER BY j.priority, j.run_after, j.id
             LIMIT 1)
         RETURNING id, payload, origin, attempts"
    )
});

/// Claims the next job that may run now. Every scheduling rule is a clause here: due, not blocked by a
/// running job with the same serial key, a free slot in its group, the schedule window for non-user work, a
/// ready engine for slskd work, then user before auto before background, oldest first.
pub fn claim(
    conn: &Connection,
    now: Timestamp,
    lease: Duration,
    gates: Gates,
    window: Window,
) -> Result<Claim, StoreError> {
    requeue_expired(conn, now)?;
    enqueue_due_track_searches(conn, now)?;
    enqueue_due_retries(conn, now)?;
    enqueue_unsearched_hunts(conn, now)?;
    let mut statement = conn.prepare_cached(&CLAIM)?;
    loop {
        let claimed = statement
            .query_row(
                named_params! {
                    ":now": now.0,
                    ":lease_until": now.plus(lease).0,
                    ":window_open": gates.window_open,
                    ":engine_ready": gates.engine_ready,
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
                next_due: next_due(conn, now, window)?,
            });
        };
        let attempt = u32::try_from(attempts).map_err(|_| StoreError::Corrupt {
            column: "jobs.attempts",
            value: attempts.to_string(),
        })?;
        match serde_json::from_str::<JobPayload>(&payload) {
            Ok(payload) => {
                return Ok(Claim::Job(ClaimedJob {
                    id,
                    payload,
                    origin: origin_from_sql(&origin)?,
                    attempt,
                }));
            }
            Err(error) => fail(
                conn,
                id,
                attempt,
                &format!("unreadable payload: {error}"),
                now,
            )?,
        }
    }
}

/// Records how a claimed run ended: done jobs are deleted, retries are rescheduled until `max_attempts`.
/// Ignored when `attempt` is no longer the job's current run (its lease expired and it was claimed again).
pub fn finish(
    conn: &Connection,
    id: JobId,
    attempt: u32,
    outcome: Result<(), JobError>,
    now: Timestamp,
) -> Result<(), StoreError> {
    match outcome {
        Ok(()) => {
            conn.execute(
                "DELETE FROM jobs WHERE id = ?1 AND attempts = ?2 AND state = 'running'",
                (id.0, attempt),
            )?;
        }
        Err(
            error @ JobError::Retry {
                after,
                refund_attempt,
                ..
            },
        ) => {
            let refund = i64::from(refund_attempt);
            conn.execute(
                "UPDATE jobs
                 SET attempts = attempts - :refund,
                     state = CASE WHEN (attempts - :refund) >= max_attempts THEN 'failed' ELSE 'queued' END,
                     run_after = :run_after, lease_until = NULL, last_error = :reason,
                     last_attempt_at = :now
                 WHERE id = :id AND attempts = :attempt AND state = 'running'",
                named_params! {
                    ":id": id.0,
                    ":attempt": attempt,
                    ":refund": refund,
                    ":run_after": now.plus(after).0,
                    ":reason": error.describe(),
                    ":now": now.0,
                },
            )?;
            after_failure(conn, id, now);
        }
        Err(error @ JobError::Permanent(_)) => fail(conn, id, attempt, &error.describe(), now)?,
    }
    Ok(())
}

/// Pushes the leases of runs still in progress forward, so a long job is never claimed a second time.
pub fn renew(
    conn: &Connection,
    runs: &[(JobId, u32)],
    lease_until: Timestamp,
) -> Result<(), StoreError> {
    let mut statement = conn.prepare_cached(
        "UPDATE jobs SET lease_until = ?3 WHERE id = ?1 AND attempts = ?2 AND state = 'running'",
    )?;
    for (id, attempt) in runs {
        statement.execute((id.0, attempt, lease_until.0))?;
    }
    Ok(())
}

/// Hands runs abandoned at shutdown back to the queue now instead of when their leases expire. The attempt
/// they used is given back: they were stopped, they didn't fail.
pub fn release(conn: &Connection, runs: &[(JobId, u32)]) -> Result<(), StoreError> {
    let mut statement = conn.prepare_cached(
        "UPDATE jobs SET state = 'queued', lease_until = NULL, attempts = attempts - 1
         WHERE id = ?1 AND attempts = ?2 AND state = 'running'",
    )?;
    for (id, attempt) in runs {
        statement.execute((id.0, attempt))?;
    }
    Ok(())
}

/// Deletes the failed jobs. History only: queued and running work is untouched, so a clean queue can be watched
/// from empty after a burst of old failures.
pub fn clear_failed(conn: &Connection) -> Result<u32, StoreError> {
    let removed = conn.execute("DELETE FROM jobs WHERE state = 'failed'", [])?;
    Ok(u32::try_from(removed).unwrap_or(u32::MAX))
}

fn fail(
    conn: &Connection,
    id: JobId,
    attempt: u32,
    reason: &str,
    now: Timestamp,
) -> Result<(), StoreError> {
    conn.execute(
        "UPDATE jobs SET state = 'failed', lease_until = NULL, last_error = ?3, last_attempt_at = ?4
         WHERE id = ?1 AND attempts = ?2 AND state = 'running'",
        (id.0, attempt, reason, now.0),
    )?;
    after_failure(conn, id, now);
    Ok(())
}

/// Keeps the durable record and rotates the monitor. Neither may undo the fact that the job is failed, so a failure
/// here is logged rather than returned.
fn after_failure(conn: &Connection, id: JobId, now: Timestamp) {
    if let Err(error) = super::failures::record(conn, id, now) {
        tracing::warn!(%error, "could not keep a durable record of a failed job");
    }
    if let Err(error) = super::failures::prune(conn) {
        tracing::warn!(%error, "could not rotate the failed job monitor");
    }
}

/// 10.2: a failed track whose wait has ended gets one automatic retry, as a track search that asks the peers
/// again. Dispatching **advances the wait to the next rung in the same statement**, so a claim can never see it
/// due twice — that was an endless loop. The budget (`TrackRetry::MAX_ATTEMPTS`) ends the ladder, and the last
/// rung asks for a fresh release search (10.4).
fn enqueue_due_retries(conn: &Connection, now: Timestamp) -> Result<usize, StoreError> {
    let enqueued = conn.execute(
        "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, serial_key, dedupe_key,
             state, run_after, max_attempts)
         SELECT 'track_search', t.release_id,
             json_object('kind', 'track_search', 'release', t.release_id, 'track', t.position),
             'auto', 1, 'search', NULL,
             'track-search:' || t.release_id || ':' || t.position,
             'queued', :now, 5
         FROM tracks t JOIN releases r ON r.id = t.release_id
         WHERE t.wanted = 1 AND t.outcome = 'missing' AND r.hunt = 'hunting'
           AND t.retry_next_try_at IS NOT NULL AND t.retry_next_try_at <= :now
           AND t.retry_attempts < :max
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'failed' DO NOTHING",
        named_params! { ":now": now.0, ":max": i64::from(domain::TrackRetry::MAX_ATTEMPTS) },
    )?;
    if enqueued == 0 {
        return Ok(0);
    }
    // One attempt spent, next wait already running. The last attempt leaves no wait, so nothing retries it again.
    conn.execute(
        "UPDATE tracks
         SET retry_attempts = retry_attempts + 1,
             retry_next_try_at = CASE WHEN retry_attempts + 1 >= :max THEN NULL
                 ELSE :now + CASE retry_attempts + 1
                     WHEN 1 THEN 1800000 WHEN 2 THEN 3600000 WHEN 3 THEN 7200000
                     WHEN 4 THEN 14400000 ELSE 86400000 END END
         WHERE wanted = 1 AND outcome = 'missing'
           AND retry_next_try_at IS NOT NULL AND retry_next_try_at <= :now
           AND retry_attempts < :max",
        named_params! { ":now": now.0, ":max": i64::from(domain::TrackRetry::MAX_ATTEMPTS) },
    )?;
    Ok(enqueued)
}

/// A hunt that has never had a release search, and has no whole-folder source left, gets one. That is a manual
/// pick whose folder failed: per-track searches only rebuild a mix, while a release search finds another peer
/// holding the whole record. Excluded once any release-search job exists, so a failed search is not re-queued on
/// every claim.
fn enqueue_unsearched_hunts(conn: &Connection, now: Timestamp) -> Result<usize, StoreError> {
    let enqueued = conn.execute(
        "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, serial_key, dedupe_key,
             state, run_after, max_attempts)
         SELECT 'release_search', r.id,
             json_object('kind', 'release_search', 'release', r.id),
             'user', 0, 'search', NULL,
             'release-search:' || r.id,
             'queued', :now, 5
         FROM releases r
         WHERE r.hunt = 'hunting'
           AND EXISTS (SELECT 1 FROM tracks t
                       WHERE t.release_id = r.id AND t.wanted = 1 AND t.outcome = 'missing')
           AND NOT EXISTS (SELECT 1 FROM jobs j
                       WHERE j.release_id = r.id AND j.kind = 'release_search')
           AND (
               (r.last_search_at IS NULL
                AND NOT EXISTS (SELECT 1 FROM sources s
                            WHERE s.release_id = r.id AND s.found_by = 'release_search'
                              AND s.rejected_at IS NULL))
               OR (r.download_requested_at IS NOT NULL
                   AND r.download_requested_at > COALESCE(r.last_search_at, 0)
                   AND NOT EXISTS (SELECT 1 FROM transfers t
                               WHERE t.release_id = r.id
                                 AND t.state IN ('requested', 'queued_at_peer', 'in_progress')))
           )",
        named_params! { ":now": now.0 },
    )?;
    Ok(enqueued)
}

/// P8: a missing track whose wait has ended is queued for another search. The wait lives on the track row, so it
/// survives a restart, and the claim materializes it — the job that set the wait has already finished, so its
/// dedupe key is free by now.
fn enqueue_due_track_searches(conn: &Connection, now: Timestamp) -> Result<usize, StoreError> {
    let enqueued = conn.execute(
        "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, serial_key, dedupe_key,
             state, run_after, max_attempts)
         SELECT 'track_search', t.release_id,
             json_object('kind', 'track_search', 'release', t.release_id, 'track', t.position),
             'background', 2, 'search', NULL,
             'track-search:' || t.release_id || ':' || t.position,
             'queued', :now, 5
         FROM tracks t JOIN releases r ON r.id = t.release_id
         WHERE t.wanted = 1 AND t.outcome = 'missing' AND r.hunt = 'hunting'
           AND t.hunt_next_try_at IS NOT NULL AND t.hunt_next_try_at <= :now
         ON CONFLICT (dedupe_key) WHERE dedupe_key IS NOT NULL AND state <> 'failed' DO NOTHING",
        named_params! { ":now": now.0 },
    )?;
    Ok(enqueued)
}

fn next_due(
    conn: &Connection,
    now: Timestamp,
    window: Window,
) -> Result<Option<Timestamp>, StoreError> {
    // The jobs branches walk `jobs_claimable` in order and stop at the first row, never an aggregate: `min(run_after)`
    // cannot use the `run_after` prefix of the index, so it reads every queued job to find the row the ordered scan
    // finds first (1.4 ms against 0.03 ms with 50k queued jobs). Each arm is a subquery because `ORDER BY … LIMIT`
    // cannot attach to a `UNION ALL` arm directly. The track branches keep `min`, because no index orders `tracks` by
    // their schedule and `ORDER BY … LIMIT 1` would sort the table instead.
    let due: Option<i64> = conn.query_row(
        "SELECT min(at) FROM (
             SELECT at FROM (
                 SELECT run_after AS at FROM jobs WHERE state = 'queued' AND run_after > :now
                     ORDER BY priority, run_after, id LIMIT 1)
             UNION ALL
             SELECT at FROM (
                 SELECT lease_until AS at FROM jobs WHERE state = 'running'
                     ORDER BY lease_until LIMIT 1)
             UNION ALL
             SELECT min(t.hunt_next_try_at) AS at FROM tracks t JOIN releases r ON r.id = t.release_id
                 WHERE t.wanted = 1 AND t.outcome = 'missing' AND r.hunt = 'hunting'
                   AND t.hunt_next_try_at > :now
             UNION ALL
             SELECT min(t.retry_next_try_at) AS at FROM tracks t JOIN releases r ON r.id = t.release_id
                 WHERE t.wanted = 1 AND t.outcome = 'missing' AND r.hunt = 'hunting'
                   AND t.retry_next_try_at > :now AND t.retry_attempts < :max)",
        named_params! { ":now": now.0, ":max": i64::from(domain::TrackRetry::MAX_ATTEMPTS) },
        |row| row.get(0),
    )?;
    let due = due.map(Timestamp);
    match (window.open, window.opens_at) {
        // A closed window with non-user work waiting: waking at the opening is the only thing that helps.
        (false, Some(opens_at)) if !user_work_waiting(conn, now)? => Ok(Some(opens_at)),
        _ => Ok(due),
    }
}

/// Whether any queued job that the window holds could run once it opens, or is already waiting only on a slot.
fn user_work_waiting(conn: &Connection, now: Timestamp) -> Result<bool, StoreError> {
    let count: i64 = conn.query_row(
        "SELECT count(*) FROM jobs j
         WHERE j.state = 'queued' AND j.origin = 'user' AND j.run_after > ?1",
        [now.0],
        |row| row.get(0),
    )?;
    Ok(count > 0)
}

#[cfg(test)]
mod tests {
    use rusqlite::named_params;

    use super::CLAIM;
    use crate::store::open_in_memory;

    /// The claim must be a seek on `jobs_claimable` and not a scan. Timed in a test, this either fails on a busy
    /// machine or passes on one with a lost index; read from the query plan, it says the same thing every run.
    #[test]
    fn claim_is_a_seek_on_the_claimable_index() {
        let conn = open_in_memory().unwrap();
        let sql = format!("EXPLAIN QUERY PLAN {}", &*CLAIM);
        let mut statement = conn.prepare(&sql).unwrap();
        let plan = statement
            .query_map(
                named_params! {
                    ":now": i64::MIN,
                    ":lease_until": i64::MIN,
                    ":window_open": 0,
                    ":engine_ready": 0,
                },
                |row| row.get::<_, String>(3),
            )
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap()
            .join("\n");

        assert!(
            plan.contains("jobs_claimable"),
            "the claim walks the claimable index; a plan without it is a scan of every job:\n{plan}"
        );
        // The regression this guards: `ORDER BY` cannot be served from the scan, so SQLite sorts the whole queue.
        assert!(
            !plan.contains("TEMP B-TREE"),
            "the claim orders from the index rather than sorting the queue:\n{plan}"
        );
    }
}
