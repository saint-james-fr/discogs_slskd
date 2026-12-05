//! The claim query's rules, one table row each. Store-level: rows are arranged with `enqueue` and inspected
//! with SQL.
#![cfg(test)]

use std::time::Duration;

use domain::{JobPayload, ReleaseId, Timestamp, TransferId};
use dss_core::jobs::{Claim, Gates, JobError, JobId, Origin, Window};
use dss_core::store::open_in_memory;
use dss_core::testing::{claim, enqueue, finish, release, renew, save_release};
use rusqlite::Connection;

const T0: Timestamp = Timestamp(1_000_000);
const LEASE: Duration = Duration::from_mins(1);
const WINDOW_CLOSED: Gates = Gates {
    window_open: false,
    engine_ready: true,
};

fn search(release: i64) -> JobPayload {
    JobPayload::ReleaseSearch {
        release: ReleaseId(release),
    }
}

fn cancel(release: i64) -> JobPayload {
    JobPayload::CancelTransfers {
        release: ReleaseId(release),
        transfers: vec![TransferId::from("t")],
    }
}

fn add(conn: &Connection, payload: &JobPayload, origin: Origin, run_after: Timestamp) -> JobId {
    enqueue(conn, payload, origin, run_after).unwrap().unwrap()
}

fn claimed(conn: &Connection, now: Timestamp) -> Option<JobId> {
    match claim(conn, now, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap() {
        Claim::Job(job) => Some(job.id),
        Claim::Idle { .. } => None,
    }
}

/// Finishes the job's current run.
fn done(conn: &Connection, id: JobId, outcome: Result<(), JobError>, now: Timestamp) {
    let attempt = state(conn, id).unwrap().1;
    finish(conn, id, u32::try_from(attempt).unwrap(), outcome, now).unwrap();
}

fn state(conn: &Connection, id: JobId) -> Option<(String, i64, Option<String>)> {
    conn.query_row(
        "SELECT state, attempts, last_error FROM jobs WHERE id = ?1",
        [id.0],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )
    .ok()
}

#[test]
fn user_work_comes_before_auto_before_background_then_oldest_first() {
    let conn = open_in_memory().unwrap();
    let background = add(&conn, &search(1), Origin::Background, T0);
    let auto_new = add(&conn, &search(2), Origin::Auto, T0);
    let auto_old = add(&conn, &search(3), Origin::Auto, Timestamp(T0.0 - 10));
    let user = add(&conn, &cancel(4), Origin::User, T0);

    let order: Vec<_> = (0..4)
        .map(|_| {
            let id = claimed(&conn, T0).unwrap();
            done(&conn, id, Ok(()), T0);
            id
        })
        .collect();
    assert_eq!(order, [user, auto_old, auto_new, background]);
}

#[test]
fn future_jobs_wait_and_report_when_they_fall_due() {
    let conn = open_in_memory().unwrap();
    let later = add(
        &conn,
        &search(1),
        Origin::User,
        T0.plus(Duration::from_secs(30)),
    );

    assert_eq!(
        claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap(),
        Claim::Idle {
            next_due: Some(T0.plus(Duration::from_secs(30)))
        }
    );
    assert_eq!(
        claimed(&conn, T0.plus(Duration::from_secs(30))),
        Some(later)
    );
}

#[test]
fn a_serial_key_blocks_until_the_running_job_finishes() {
    let conn = open_in_memory().unwrap();
    let first = add(&conn, &cancel(1), Origin::User, T0);
    let second = add(&conn, &cancel(1), Origin::User, T0);
    let other_release = add(&conn, &cancel(2), Origin::User, T0);

    assert_eq!(claimed(&conn, T0), Some(first));
    assert_eq!(claimed(&conn, T0), Some(other_release));
    assert_eq!(claimed(&conn, T0), None);
    done(&conn, first, Ok(()), T0);
    assert_eq!(claimed(&conn, T0), Some(second));
}

#[test]
fn a_slot_group_runs_at_most_its_limit() {
    let conn = open_in_memory().unwrap();
    for release in 1..=3 {
        add(&conn, &search(release), Origin::User, T0);
    }
    let transfer = add(&conn, &cancel(9), Origin::Auto, T0);

    let first = claimed(&conn, T0).unwrap();
    claimed(&conn, T0).unwrap();
    assert_eq!(
        claimed(&conn, T0),
        Some(transfer),
        "a full search group doesn't block other groups"
    );
    assert_eq!(claimed(&conn, T0), None);

    done(&conn, first, Ok(()), T0);
    assert!(claimed(&conn, T0).is_some());
}

#[test]
fn a_closed_schedule_window_holds_back_everything_but_user_work() {
    let conn = open_in_memory().unwrap();
    add(&conn, &search(1), Origin::Auto, T0);
    add(&conn, &search(2), Origin::Background, T0);
    let user = add(&conn, &search(3), Origin::User, T0);

    let Claim::Job(job) = claim(&conn, T0, LEASE, WINDOW_CLOSED, Window::ALWAYS_OPEN).unwrap()
    else {
        panic!("user work should run outside the window");
    };
    assert_eq!(job.id, user);
    assert!(matches!(
        claim(&conn, T0, LEASE, WINDOW_CLOSED, Window::ALWAYS_OPEN).unwrap(),
        Claim::Idle { .. }
    ));
}

#[test]
fn slskd_work_waits_for_the_engine_even_when_the_user_asked() {
    let conn = open_in_memory().unwrap();
    add(&conn, &search(1), Origin::User, T0);
    add(&conn, &cancel(2), Origin::User, T0);
    let sync = add(
        &conn,
        &JobPayload::DiscogsSync { full: false },
        Origin::Background,
        T0,
    );
    let engine_down = Gates {
        engine_ready: false,
        ..Gates::OPEN
    };

    let Claim::Job(job) = claim(&conn, T0, LEASE, engine_down, Window::ALWAYS_OPEN).unwrap() else {
        panic!("Discogs work doesn't need the engine");
    };
    assert_eq!(job.id, sync);
    assert_eq!(
        claim(&conn, T0, LEASE, engine_down, Window::ALWAYS_OPEN).unwrap(),
        Claim::Idle {
            next_due: Some(T0.plus(LEASE))
        },
        "only the running sync's lease can change anything"
    );
    assert!(claimed(&conn, T0).is_some(), "the engine is back");
}

#[test]
fn an_expired_lease_runs_the_job_again_until_attempts_run_out() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);

    let mut now = T0;
    for attempt in 1..=5 {
        let Claim::Job(job) = claim(&conn, now, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap()
        else {
            panic!("attempt {attempt} should be claimable");
        };
        assert_eq!((job.id, job.attempt), (id, attempt));
        assert_eq!(claimed(&conn, now), None, "still leased");
        now = now.plus(LEASE);
    }
    assert_eq!(claimed(&conn, now), None);
    assert_eq!(
        state(&conn, id),
        Some((
            "failed".into(),
            5,
            Some("lease expired on the last attempt".into())
        ))
    );
}

#[test]
fn the_same_work_is_enqueued_once() {
    let conn = open_in_memory().unwrap();
    let first = enqueue(&conn, &search(1), Origin::Auto, T0).unwrap();
    assert!(first.is_some());
    assert_eq!(enqueue(&conn, &search(1), Origin::User, T0).unwrap(), None);

    let running = claimed(&conn, T0).unwrap();
    assert_eq!(enqueue(&conn, &search(1), Origin::User, T0).unwrap(), None);
    done(&conn, running, Ok(()), T0);
    assert!(
        enqueue(&conn, &search(1), Origin::User, T0)
            .unwrap()
            .is_some()
    );
}

#[test]
fn an_unreadable_payload_fails_that_job_and_the_claim_moves_on() {
    let conn = open_in_memory().unwrap();
    let broken = add(&conn, &search(1), Origin::User, T0);
    conn.execute(
        "UPDATE jobs SET payload = '{\"kind\":\"from_a_newer_version\"}' WHERE id = ?1",
        [broken.0],
    )
    .unwrap();
    let fine = add(&conn, &search(2), Origin::User, T0);

    assert_eq!(claimed(&conn, T0), Some(fine));
    let (state, _, error) = state(&conn, broken).unwrap();
    assert_eq!(state, "failed");
    assert!(error.unwrap().starts_with("unreadable payload"));
}

#[test]
fn refunded_retries_do_not_consume_attempts() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    let refund = || JobError::retry_refunding(Duration::from_secs(10), "soulseek down");

    let mut now = T0;
    for _ in 0..10 {
        assert_eq!(claimed(&conn, now), Some(id));
        done(&conn, id, Err(refund()), now);
        assert_eq!(state(&conn, id).unwrap().0, "queued");
        now = now.plus(Duration::from_secs(10));
    }
    assert_eq!(claimed(&conn, now), Some(id));
    done(&conn, id, Err(refund()), now);
    assert_eq!(state(&conn, id).unwrap().0, "queued");
}

#[test]
fn retries_back_off_then_fail_at_max_attempts() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    let retry = || JobError::retry(Duration::from_secs(10), "slskd busy");

    let mut now = T0;
    for _ in 0..4 {
        assert_eq!(claimed(&conn, now), Some(id));
        done(&conn, id, Err(retry()), now);
        assert_eq!(claimed(&conn, now), None, "backing off");
        now = now.plus(Duration::from_secs(10));
    }
    assert_eq!(claimed(&conn, now), Some(id));
    done(&conn, id, Err(retry()), now);
    assert_eq!(state(&conn, id).unwrap().0, "failed");
}

#[test]
fn a_finished_job_is_gone() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    claimed(&conn, T0).unwrap();
    done(&conn, id, Ok(()), T0);
    assert_eq!(state(&conn, id), None);
}

#[test]
fn a_run_whose_lease_expired_cannot_finish_the_next_run() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    claimed(&conn, T0).unwrap();
    let later = T0.plus(LEASE);
    assert_eq!(
        claimed(&conn, later),
        Some(id),
        "claimed again as attempt 2"
    );

    finish(&conn, id, 1, Ok(()), later).unwrap();
    finish(&conn, id, 1, Err(JobError::permanent("late")), later).unwrap();

    assert_eq!(state(&conn, id), Some(("running".into(), 2, None)));
}

#[test]
fn a_renewed_lease_keeps_a_long_run_claimed() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    claimed(&conn, T0).unwrap();

    renew(&conn, &[(id, 1)], T0.plus(LEASE * 2)).unwrap();

    assert_eq!(claimed(&conn, T0.plus(LEASE)), None);
    assert_eq!(state(&conn, id).unwrap().0, "running");
}

#[test]
fn a_released_run_is_queued_again_without_spending_an_attempt() {
    let conn = open_in_memory().unwrap();
    let id = add(&conn, &search(1), Origin::User, T0);
    claimed(&conn, T0).unwrap();

    release(&conn, &[(id, 1)]).unwrap();

    assert_eq!(state(&conn, id), Some(("queued".into(), 0, None)));
    let Claim::Job(job) = claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap() else {
        panic!("a released job is claimable at once");
    };
    assert_eq!(job.attempt, 1);
}

/// `just bench-claim`: the claim against its release budget, where timing is meaningful.
///
/// Release builds only. A debug build is unoptimised and shares the machine with the rest of the suite, so the
/// measurement says "the machine was busy", not "the query is slow"; the plan assertion in `jobs::queue` is what
/// keeps this fast in a debug run.
#[test]
#[cfg_attr(
    debug_assertions,
    ignore = "a timed benchmark; run it through just bench-claim"
)]
#[expect(
    clippy::disallowed_methods,
    reason = "a benchmark; wall time is the measurement"
)]
fn claiming_stays_fast() {
    let size = if cfg!(debug_assertions) {
        5_000
    } else {
        50_000
    };
    let conn = open_in_memory().unwrap();
    conn.execute_batch("BEGIN").unwrap();
    for release in 0..size {
        let run_after = if release % 10 == 0 {
            T0
        } else {
            T0.plus(Duration::from_hours(1))
        };
        let origin = match release % 3 {
            0 => Origin::User,
            1 => Origin::Auto,
            _ => Origin::Background,
        };
        enqueue(&conn, &search(release), origin, run_after).unwrap();
    }
    conn.execute_batch("COMMIT").unwrap();

    // Two searches fill the group, so every later claim walks past thousands of blocked due jobs.
    let started = std::time::Instant::now();
    for _ in 0..20 {
        claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap();
    }
    let per_claim = started.elapsed() / 20;
    // Shared CI runners measured ~5.7 ms for this query; 10 ms keeps the regression guard with a 2x margin.
    let budget = Duration::from_millis(if cfg!(debug_assertions) { 250 } else { 10 });
    assert!(
        per_claim < budget,
        "claim took {per_claim:?} for {size} jobs"
    );
}

#[test]
fn a_hunting_release_with_no_full_source_gets_one_release_search() {
    use domain::ReleaseBuilder;
    use rusqlite::OptionalExtension;

    let conn = open_in_memory().unwrap();
    // A manual pick that never had a release search: hunting, a missing track, no source left.
    let release = ReleaseBuilder::new(ReleaseId(7))
        .tracks(&["1"])
        .hunting(T0)
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();

    let _claimed = claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap();

    let kind: Option<String> = conn
        .query_row("SELECT kind FROM jobs WHERE release_id = 7", [], |row| {
            row.get(0)
        })
        .optional()
        .unwrap();
    assert_eq!(
        kind.as_deref(),
        Some("release_search"),
        "the repair search finds another peer holding the whole record"
    );

    // A second claim does not enqueue it again while the job exists or after it failed.
    let _claimed = claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM jobs WHERE release_id = 7",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 1, "one repair search, not one per claim");
}

#[test]
fn an_intent_newer_than_the_last_search_gets_one_more_search() {
    use domain::{LastSearch, ReleaseBuilder, Transfer, TransferState};
    use rusqlite::OptionalExtension;

    let conn = open_in_memory().unwrap();
    let mut release = ReleaseBuilder::new(ReleaseId(8))
        .tracks(&["1"])
        .hunting(T0)
        .build()
        .unwrap();
    release.last_search = Some(LastSearch {
        at: Timestamp(T0.0 - 1_000),
        query: "old".into(),
        found: 1,
    });
    release.download_requested_at = Some(T0);
    save_release(&conn, None, &release).unwrap();

    let _claimed = claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap();

    let kind: Option<String> = conn
        .query_row("SELECT kind FROM jobs WHERE release_id = 8", [], |row| {
            row.get(0)
        })
        .optional()
        .unwrap();
    assert_eq!(
        kind.as_deref(),
        Some("release_search"),
        "the intent came after the search that found the sources, so one more may continue the download"
    );

    // An active transfer means the download is already moving; no search is queued.
    let conn = open_in_memory().unwrap();
    let mut moving = release.clone();
    moving.transfers.push(Transfer {
        id: "8:1".into(),
        track: "1".into(),
        peer: "peer".into(),
        remote_path: String::new(),
        state: TransferState::Requested,
    });
    save_release(&conn, None, &moving).unwrap();
    let _claimed = claim(&conn, T0, LEASE, Gates::OPEN, Window::ALWAYS_OPEN).unwrap();
    let count: i64 = conn
        .query_row(
            "SELECT count(*) FROM jobs WHERE release_id = 8 AND kind = 'release_search'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(count, 0, "nothing to search while a transfer is active");
}
