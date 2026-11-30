//! The diagnostics job table: a failed job says when it last ran, and the reason it carries is the whole reason.
#![cfg(test)]

use std::time::Duration;

use domain::{JobPayload, ReleaseId, Timestamp};
use dss_core::doctor::job_rows;
use dss_core::jobs::{Claim, Gates, JobError, Origin, Window};
use dss_core::store::open_in_memory;
use dss_core::testing::{claim, enqueue, finish};

#[test]
fn a_failed_job_remembers_when_it_last_ran() {
    let conn = open_in_memory().unwrap();
    let payload = JobPayload::ReleaseSearch {
        release: ReleaseId(1),
    };
    let id = enqueue(&conn, &payload, Origin::User, Timestamp(0))
        .unwrap()
        .unwrap();

    let claimed = claim(
        &conn,
        Timestamp(42_000),
        Duration::from_mins(1),
        Gates::OPEN,
        Window::ALWAYS_OPEN,
    )
    .unwrap();
    let Claim::Job(job) = claimed else {
        panic!("the due job should be claimed");
    };
    let running = job_rows(&conn).unwrap();
    assert_eq!(running[0].state, "running");
    assert_eq!(
        running[0].last_attempt_at,
        Some(42_000),
        "a claim records when the attempt started"
    );

    finish(
        &conn,
        job.id,
        job.attempt,
        Err(JobError::permanent(std::io::Error::other(
            "slskd refused: the Id field must be a positive integer",
        ))),
        Timestamp(43_000),
    )
    .unwrap();

    let jobs = job_rows(&conn).unwrap();
    assert_eq!(jobs[0].state, "failed");
    assert_eq!(jobs[0].id, id.0);
    assert_eq!(
        jobs[0].last_attempt_at,
        Some(43_000),
        "a failure records when it was tried"
    );
    assert!(
        jobs[0]
            .last_error
            .as_deref()
            .is_some_and(|error| error.contains("the Id field must be a positive integer")),
        "the page can print the whole reason"
    );
}

#[test]
fn a_job_that_never_ran_has_no_attempt_time() {
    let conn = open_in_memory().unwrap();
    enqueue(
        &conn,
        &JobPayload::ReleaseSearch {
            release: ReleaseId(1),
        },
        Origin::User,
        Timestamp(0),
    )
    .unwrap();

    let jobs = job_rows(&conn).unwrap();
    assert_eq!(jobs[0].state, "queued");
    assert_eq!(jobs[0].last_attempt_at, None);
    assert_eq!(jobs[0].run_after, 0);
}
