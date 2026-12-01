//! The diagnostics job table: a failed job says when it last ran, and the reason it carries is the whole reason.
#![cfg(test)]

use std::time::Duration;

use domain::{JobPayload, ReleaseBuilder, ReleaseId, Timestamp};
use dss_core::doctor::{job_groups, job_rows};
use dss_core::jobs::{Claim, Gates, JobError, Origin, Window};
use dss_core::store::open_in_memory;
use dss_core::testing::{claim, enqueue, finish, save_release};

#[test]
fn a_failed_job_remembers_when_it_last_ran() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
    save_release(&conn, None, &release).unwrap();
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
    assert_eq!(running[0].origin, "user");
    assert_eq!(running[0].max_attempts, 5);
    assert_eq!(running[0].release, Some(1));
    assert_eq!(running[0].release_artist.as_deref(), Some("Artist"));
    assert_eq!(running[0].release_title.as_deref(), Some("Album"));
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

/// The page groups by release, kind and reason: three track searches on one release are one line, not three.
#[test]
fn identical_problems_on_one_release_form_one_group() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
    save_release(&conn, None, &release).unwrap();
    for position in ["A1", "A2", "A3"] {
        enqueue(
            &conn,
            &JobPayload::TrackSearch {
                release: ReleaseId(1),
                track: position.into(),
            },
            Origin::Auto,
            Timestamp(0),
        )
        .unwrap();
    }

    let jobs = job_groups(&conn).unwrap();
    assert_eq!(jobs.total, 3);
    assert_eq!(jobs.queued, 3);
    assert_eq!(jobs.groups.len(), 1);
    let group = &jobs.groups[0];
    assert_eq!(group.kind, "track_search");
    assert_eq!(group.count, 3);
    assert_eq!(group.origin, "auto");
    assert_eq!(group.release, Some(1));
    assert_eq!(group.release_artist.as_deref(), Some("Artist"));
}

/// Two different reasons on the same release and kind are still one problem; the row shows the latest reason.
#[test]
fn one_kind_on_one_release_is_one_group_with_the_latest_reason() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1)).build().unwrap();
    save_release(&conn, None, &release).unwrap();
    for (position, message, at) in [
        ("A1", "first failure", 1_000_i64),
        ("A2", "second failure", 2_000_i64),
    ] {
        enqueue(
            &conn,
            &JobPayload::TrackSearch {
                release: ReleaseId(1),
                track: position.into(),
            },
            Origin::Auto,
            Timestamp(0),
        )
        .unwrap();
        let claimed = claim(
            &conn,
            Timestamp(at),
            Duration::from_mins(1),
            Gates::OPEN,
            Window::ALWAYS_OPEN,
        )
        .unwrap();
        let Claim::Job(job) = claimed else {
            panic!("the queued job should be claimed");
        };
        finish(
            &conn,
            job.id,
            job.attempt,
            Err(JobError::permanent(std::io::Error::other(message))),
            Timestamp(at + 1),
        )
        .unwrap();
    }

    let jobs = job_groups(&conn).unwrap();
    assert_eq!(jobs.failed, 2);
    assert_eq!(
        jobs.groups.len(),
        1,
        "one kind on one release is one problem"
    );
    let group = &jobs.groups[0];
    assert_eq!(group.count, 2);
    assert_eq!(
        group.last_error.as_deref(),
        Some("second failure"),
        "the latest attempt's reason is the one that still applies"
    );
    assert_eq!(group.last_attempt_at, Some(2_001));
}
