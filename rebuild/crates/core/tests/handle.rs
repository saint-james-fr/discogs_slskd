//! `handle` and `sync_release`: one transaction per input, one notice per committed change.
#![cfg(test)]

use std::sync::Arc;
use std::time::Duration;

use domain::{HuntState, Input, Position, Rejected, Release, ReleaseId, SyncedRelease, Timestamp};
use dss_core::clock::ManualClock;
use dss_core::jobs::Origin;
use dss_core::release::HandleError;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{load_release, with_connection};
use dss_core::{App, Notice};
use dss_testkit::release;
use tokio::sync::broadcast::Receiver;

fn app() -> App {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    App::new(writer, Arc::new(ManualClock::new(Timestamp(1_000_000))))
}

fn synced(positions: &[&str]) -> SyncedRelease {
    release(42, "Artist - Album", positions)
}

fn drain(notices: &mut Receiver<Notice>) -> Vec<Notice> {
    std::iter::from_fn(|| notices.try_recv().ok()).collect()
}

async fn count(app: &App, sql: &'static str) -> i64 {
    with_connection(app, move |conn| conn.query_row(sql, [], |row| row.get(0)))
        .await
        .unwrap()
}

async fn load(app: &App, id: ReleaseId) -> Release {
    with_connection(app, move |conn| load_release(conn, id))
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn first_sync_creates_the_release_and_announces_it_once() {
    let app = app();
    let mut notices = app.subscribe();

    let id = app
        .sync_release(synced(&["A1", "A2"]), Origin::Auto)
        .await
        .unwrap();

    assert!(load(&app, id).await.tracks.iter().all(|track| track.wanted));
    assert_eq!(drain(&mut notices), [Notice::ReleaseChanged(id)]);
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
}

#[tokio::test]
async fn a_rejected_first_sync_leaves_no_release_behind() {
    let app = app();
    let mut notices = app.subscribe();

    let result = app.sync_release(synced(&["A1", "A1"]), Origin::Auto).await;

    assert!(matches!(
        result,
        Err(HandleError::Rejected(Rejected::DuplicatePosition(_)))
    ));
    assert_eq!(count(&app, "SELECT count(*) FROM releases").await, 0);
    assert_eq!(drain(&mut notices), []);
}

#[tokio::test]
async fn an_identical_resync_writes_and_announces_nothing() {
    let app = app();
    let id = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let again = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();

    assert_eq!(again, id);
    assert_eq!(drain(&mut notices), []);
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
}

#[tokio::test]
async fn a_rejected_input_writes_and_announces_nothing() {
    let app = app();
    let id = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let result = app
        .handle(
            id,
            Input::SetTrackWanted {
                position: Position::from("Z9"),
                wanted: false,
            },
            Origin::User,
        )
        .await;

    assert!(matches!(
        result,
        Err(HandleError::Rejected(Rejected::UnknownTrack(_)))
    ));
    assert_eq!(drain(&mut notices), []);
}

#[tokio::test]
async fn an_unknown_release_is_an_error() {
    let app = app();
    let result = app
        .handle(ReleaseId(404), Input::HuntRelease, Origin::User)
        .await;
    assert!(matches!(
        result,
        Err(HandleError::UnknownRelease(ReleaseId(404)))
    ));
}

#[tokio::test]
async fn hunting_enqueues_the_search_with_the_state_change() {
    let app = app();
    let id = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    app.handle(id, Input::HuntRelease, Origin::User)
        .await
        .unwrap();

    assert_eq!(drain(&mut notices), [Notice::ReleaseChanged(id)]);
    assert_eq!(
        count(
            &app,
            "SELECT count(*) FROM jobs WHERE kind = 'release_search' AND origin = 'user'"
        )
        .await,
        1
    );
}

#[tokio::test]
async fn a_caller_that_stops_waiting_still_gets_the_commit_announced() {
    let app = app();
    let id = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let pending = app.handle(id, Input::HuntRelease, Origin::User);
    // One poll hands the request to the writer; then the caller gives up.
    drop(tokio::time::timeout(Duration::ZERO, pending).await);

    let notice = tokio::time::timeout(Duration::from_secs(5), notices.recv()).await;
    assert_eq!(notice.unwrap().unwrap(), Notice::ReleaseChanged(id));
}

#[tokio::test]
async fn a_failure_while_enqueuing_leaves_neither_state_nor_job_nor_notice() {
    let app = app();
    let id = app
        .sync_release(synced(&["A1"]), Origin::Auto)
        .await
        .unwrap();
    with_connection(&app, |conn| {
        conn.execute_batch(
            "CREATE TRIGGER jobs_refuse BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
        )
    })
    .await
    .unwrap();
    let mut notices = app.subscribe();

    let result = app.handle(id, Input::HuntRelease, Origin::User).await;

    assert!(matches!(result, Err(HandleError::Store(_))));
    assert_eq!(load(&app, id).await.hunt, HuntState::NotHunted);
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
    assert_eq!(drain(&mut notices), []);
}
