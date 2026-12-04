//! The Needs you prefilter: each clause is the necessary half of one lane's test, so a store where a rollup drifted
//! (the doctor's repair case) still shows every lane the tables say.
#![cfg(test)]

use domain::{
    FailureReason, FileId, JobPayload, Lane, ReleaseBuilder, ReleaseId, Timestamp, TrackRetry,
    TransferState,
};
use std::time::Duration;

use dss_core::jobs::{Claim, Gates, JobError, Origin, Window};
use dss_core::release::needs_you;
use dss_core::store::open_in_memory;
use dss_core::testing::{claim, enqueue, finish, save_release};
use rusqlite::Connection;

fn lanes_of(conn: &Connection, id: ReleaseId) -> Vec<Lane> {
    needs_you(conn)
        .unwrap()
        .into_iter()
        .find(|entry| entry.release == id)
        .map(|entry| entry.lanes.into_iter().map(|lane| lane.lane).collect())
        .unwrap_or_default()
}

fn save(conn: &mut Connection, release: &domain::Release) {
    let tx = conn.transaction().unwrap();
    save_release(&tx, None, release).unwrap();
    tx.commit().unwrap();
}

#[test]
fn every_lane_clause_reaches_the_loader() {
    let mut conn = open_in_memory().unwrap();

    // Incomplete album: one track filed, one wanted track missing.
    let incomplete = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(1))
        .build()
        .unwrap();
    save(&mut conn, &incomplete);

    // A track whose library write failed.
    let cant_file = ReleaseBuilder::new(ReleaseId(2))
        .tracks(&["B1"])
        .transfer(
            "2:B1",
            "B1",
            "peer",
            TransferState::Failed(FailureReason::LibraryWrite),
        )
        .build()
        .unwrap();
    save(&mut conn, &cant_file);

    // Out of retries and not found yet are track state the builder does not expose; the store owns the rows.
    let retried = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["C1"])
        .build()
        .unwrap();
    save(&mut conn, &retried);
    conn.execute(
        "UPDATE tracks SET retry_attempts = ?, retry_next_try_at = NULL WHERE release_id = 3",
        [TrackRetry::MAX_ATTEMPTS],
    )
    .unwrap();

    let searched = ReleaseBuilder::new(ReleaseId(4))
        .tracks(&["D1"])
        .build()
        .unwrap();
    save(&mut conn, &searched);
    conn.execute(
        "UPDATE tracks SET hunt_misses = 3, hunt_next_try_at = 1 WHERE release_id = 4",
        [],
    )
    .unwrap();

    // A search that could not run leaves a failed search job.
    let stopped = ReleaseBuilder::new(ReleaseId(5))
        .tracks(&["E1"])
        .build()
        .unwrap();
    save(&mut conn, &stopped);
    let job = enqueue(
        &conn,
        &JobPayload::ReleaseSearch {
            release: ReleaseId(5),
        },
        Origin::User,
        Timestamp(0),
    )
    .unwrap()
    .unwrap();
    let Claim::Job(claimed) = claim(
        &conn,
        Timestamp(0),
        Duration::from_mins(1),
        Gates::OPEN,
        Window::ALWAYS_OPEN,
    )
    .unwrap() else {
        panic!("the queued search is due");
    };
    assert_eq!(claimed.id, job);
    finish(
        &conn,
        job,
        claimed.attempt,
        Err(JobError::permanent("slskd is not answering")),
        Timestamp(0),
    )
    .unwrap();

    // A never-hunted release with nothing found or filed asks for nothing and never reaches the loader.
    let clean = ReleaseBuilder::new(ReleaseId(6))
        .tracks(&["F1"])
        .build()
        .unwrap();
    save(&mut conn, &clean);

    assert_eq!(lanes_of(&conn, ReleaseId(1)), [Lane::IncompleteAlbum]);
    assert_eq!(lanes_of(&conn, ReleaseId(2)), [Lane::CantFile]);
    assert_eq!(lanes_of(&conn, ReleaseId(3)), [Lane::OutOfRetries]);
    assert_eq!(lanes_of(&conn, ReleaseId(4)), [Lane::NotFoundYet]);
    assert_eq!(lanes_of(&conn, ReleaseId(5)), [Lane::SearchStopped]);
    assert!(
        lanes_of(&conn, ReleaseId(6)).is_empty(),
        "a release with nothing found, filed, spent or failed cannot ask"
    );
}

#[test]
fn a_drifted_rollup_does_not_hide_a_lane() {
    let mut conn = open_in_memory().unwrap();
    let incomplete = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1", "A2"])
        .filed("A1", FileId(1))
        .build()
        .unwrap();
    save(&mut conn, &incomplete);

    // The state doctor/repair_rollups exist for: the stored count disagrees with the tracks.
    conn.execute("UPDATE releases SET filed_count = 0 WHERE id = 1", [])
        .unwrap();
    assert_eq!(
        lanes_of(&conn, ReleaseId(1)),
        [Lane::IncompleteAlbum],
        "the prefilter reads tracks, not the stored rollup"
    );
}

/// The failed-search half of the prefilter runs for every candidate release and again for the stopped-search set.
/// Both shapes must stay an index lookup rather than a walk over every job ever recorded.
#[test]
fn the_failed_search_prefilter_uses_its_partial_index() {
    let conn = open_in_memory().unwrap();
    let plan = |sql: &str| -> Vec<String> {
        conn.prepare(sql)
            .unwrap()
            .query_map([], |row| row.get(3))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    let correlated = plan(
        "EXPLAIN QUERY PLAN
         SELECT id FROM releases r
         WHERE EXISTS (SELECT 1 FROM jobs j
                       WHERE j.release_id = r.id
                         AND j.slot_group = 'search' AND j.state = 'failed')",
    );
    assert!(
        correlated
            .iter()
            .any(|step| step.contains("jobs_failed_searches_by_release")),
        "the per-release failed-search probe should use the partial index: {correlated:?}"
    );
    let stopped = plan(
        "EXPLAIN QUERY PLAN
         SELECT DISTINCT release_id FROM jobs
         WHERE release_id IS NOT NULL AND slot_group = 'search' AND state = 'failed'",
    );
    assert!(
        stopped
            .iter()
            .any(|step| step.contains("jobs_failed_searches_by_release")),
        "the stopped-search set should use the partial index: {stopped:?}"
    );
}
