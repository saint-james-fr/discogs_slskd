//! The durable failure log: clearing or rotating the Jobs monitor must not forget why a release track failed.
#![cfg(test)]

use std::time::Duration;

use domain::{JobPayload, Position, ReleaseBuilder, ReleaseId, Timestamp};
use dss_core::jobs::{Claim, Gates, JobError, Window, failures_for_release};
use dss_core::release::get_release;
use dss_core::store::open_in_memory;
use dss_core::testing::{claim, clear_failed, enqueue, finish, save_release};
use rusqlite::Connection;

fn store() -> Connection {
    let conn = open_in_memory().unwrap();
    for id in 1..=2 {
        let release = ReleaseBuilder::new(ReleaseId(id))
            .tracks(&["A1"])
            .build()
            .unwrap();
        save_release(&conn, None, &release).unwrap();
    }
    conn
}

/// Claims the one due job and fails it permanently, as the runner does.
fn fail_one(conn: &Connection, at: Timestamp, release: i64, track: &str) -> u32 {
    enqueue(
        conn,
        &JobPayload::TrackSearch {
            release: ReleaseId(release),
            track: Position(track.to_owned()),
        },
        dss_core::jobs::Origin::User,
        at,
    )
    .unwrap();
    let Claim::Job(job) = claim(
        conn,
        at,
        Duration::from_mins(1),
        Gates::OPEN,
        Window::ALWAYS_OPEN,
    )
    .unwrap() else {
        panic!("the due job should be claimed");
    };
    finish(
        conn,
        job.id,
        job.attempt,
        Err(JobError::permanent(std::io::Error::other(
            "slskd refused: the Id field must be a positive integer",
        ))),
        at,
    )
    .unwrap();
    job.attempt
}

#[test]
fn a_failed_track_keeps_its_reason_and_track_after_the_monitor_is_cleared() {
    let conn = store();
    fail_one(&conn, Timestamp(10_000), 1, "A1");

    // The release page sees it while the monitor still holds the row.
    let detail = get_release(&conn, ReleaseId(1)).unwrap().unwrap();
    assert_eq!(detail.failures.len(), 1);
    let failure = &detail.failures[0];
    assert_eq!(failure.track, Some(Position("A1".into())));
    assert_eq!(failure.kind, "track_search");
    assert_eq!(failure.origin, "user");
    assert!(failure.reason.contains("the Id field"));
    assert_eq!(failure.at, Timestamp(10_000));

    // Clearing the Jobs monitor is a monitor action: the durable record stays.
    let removed = clear_failed(&conn).unwrap();
    assert_eq!(removed, 1);
    assert_eq!(
        failures_for_release(&conn, ReleaseId(1), 10).unwrap().len(),
        1
    );
    assert_eq!(
        get_release(&conn, ReleaseId(1))
            .unwrap()
            .unwrap()
            .failures
            .len(),
        1
    );
}

#[test]
fn the_monitor_keeps_the_last_hundred_but_the_release_keeps_every_failure() {
    let conn = store();
    for index in 0..101 {
        fail_one(&conn, Timestamp(10_000 + index), 1, "A1");
    }

    let failed_in_monitor: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM jobs WHERE state = 'failed'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(failed_in_monitor, 100, "the monitor rotates at 100");

    let history = failures_for_release(&conn, ReleaseId(1), 200).unwrap();
    assert_eq!(
        history.len(),
        101,
        "the release keeps every failure after its monitor row rotates"
    );
    assert_eq!(history[0].track, Some(Position("A1".into())));
}
