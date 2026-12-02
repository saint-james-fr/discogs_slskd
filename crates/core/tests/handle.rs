//! `handle` and `list_release`: one transaction per input, one notice per committed change.
#![cfg(test)]

use std::sync::Arc;
use std::time::Duration;

use domain::{HuntState, Input, Position, Rejected, Release, ReleaseId, Timestamp};
use dss_core::clock::ManualClock;
use dss_core::jobs::Origin;
use dss_core::release::HandleError;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{load_release, with_connection};
use dss_core::{App, Notice};
use dss_testkit::{DiscogsRelease, MemorySecrets, release};
use tokio::sync::broadcast::Receiver;

fn app() -> App {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    App::new(
        writer,
        Arc::new(ManualClock::new(Timestamp(1_000_000))),
        Arc::new(MemorySecrets::default()),
    )
}

fn fixture(positions: &[&str]) -> DiscogsRelease {
    release(42, "Artist - Album", positions)
}

/// Listed, then fetched, as the sync and its fetch job do. The finished fetch job stays queued: these tests run
/// no runner.
async fn synced(app: &App, positions: &[&str]) -> ReleaseId {
    let release = fixture(positions);
    let id = app
        .list_release(release.listed, Origin::Background)
        .await
        .unwrap();
    app.handle(
        id,
        Input::ReleaseFetched(Box::new(release.fetched)),
        Origin::Background,
    )
    .await
    .unwrap();
    id
}

async fn refuse_jobs(app: &App) {
    with_connection(app, |conn| {
        conn.execute_batch(
            "CREATE TRIGGER jobs_refuse BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
        )
    })
    .await
    .unwrap();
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
async fn first_listing_creates_the_release_with_its_fetch_job_and_announces_it_once() {
    let app = app();
    let mut notices = app.subscribe();

    let id = app
        .list_release(fixture(&["A1"]).listed, Origin::Background)
        .await
        .unwrap();

    assert!(!load(&app, id).await.tracklist_fetched);
    assert_eq!(
        drain(&mut notices),
        [Notice::ReleaseChanged {
            release: id,
            library_disk: false,
        }]
    );
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
    assert_eq!(
        count(
            &app,
            "SELECT count(*) FROM jobs WHERE kind = 'fetch_release'"
        )
        .await,
        1
    );
}

#[tokio::test]
async fn listing_again_before_the_fetch_queues_nothing_more_and_announces_nothing() {
    let app = app();
    let id = app
        .list_release(fixture(&["A1"]).listed, Origin::Background)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let again = app
        .list_release(fixture(&["A1"]).listed, Origin::Background)
        .await
        .unwrap();

    assert_eq!(again, id);
    assert_eq!(drain(&mut notices), []);
    assert_eq!(count(&app, "SELECT count(*) FROM jobs").await, 1);
}

#[tokio::test]
async fn a_new_release_whose_fetch_cannot_be_queued_leaves_nothing_behind() {
    let app = app();
    refuse_jobs(&app).await;
    let mut notices = app.subscribe();

    let result = app
        .list_release(fixture(&["A1"]).listed, Origin::Background)
        .await;

    assert!(matches!(result, Err(HandleError::Store(_))));
    assert_eq!(count(&app, "SELECT count(*) FROM releases").await, 0);
    assert_eq!(drain(&mut notices), []);
}

#[tokio::test]
async fn a_rejected_tracklist_writes_and_announces_nothing() {
    let app = app();
    let id = app
        .list_release(fixture(&[]).listed, Origin::Background)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let result = app
        .handle(
            id,
            Input::ReleaseFetched(Box::new(fixture(&["A1", "A1"]).fetched)),
            Origin::Background,
        )
        .await;

    assert!(matches!(
        result,
        Err(HandleError::Rejected(Rejected::DuplicatePosition(_)))
    ));
    assert!(!load(&app, id).await.tracklist_fetched);
    assert_eq!(drain(&mut notices), []);
}

#[tokio::test]
async fn an_identical_fetch_writes_and_announces_nothing() {
    let app = app();
    let id = synced(&app, &["A1"]).await;
    let mut notices = app.subscribe();
    let history = count(&app, "SELECT count(*) FROM release_history").await;

    app.handle(
        id,
        Input::ReleaseFetched(Box::new(fixture(&["A1"]).fetched)),
        Origin::Background,
    )
    .await
    .unwrap();

    assert_eq!(drain(&mut notices), []);
    assert_eq!(
        count(&app, "SELECT count(*) FROM release_history").await,
        history
    );
}

#[tokio::test]
async fn a_rejected_input_writes_and_announces_nothing() {
    let app = app();
    let id = synced(&app, &["A1"]).await;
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
    let id = synced(&app, &["A1"]).await;
    let mut notices = app.subscribe();

    app.handle(id, Input::HuntRelease, Origin::User)
        .await
        .unwrap();

    assert_eq!(
        drain(&mut notices),
        [Notice::ReleaseChanged {
            release: id,
            library_disk: false,
        }]
    );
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
    let id = synced(&app, &["A1"]).await;
    let mut notices = app.subscribe();

    let pending = app.handle(id, Input::HuntRelease, Origin::User);
    // One poll hands the request to the writer; then the caller gives up.
    drop(tokio::time::timeout(Duration::ZERO, pending).await);

    let notice = tokio::time::timeout(Duration::from_secs(5), notices.recv()).await;
    assert_eq!(
        notice.unwrap().unwrap(),
        Notice::ReleaseChanged {
            release: id,
            library_disk: false,
        }
    );
}

#[tokio::test]
async fn a_failure_while_enqueuing_leaves_neither_state_nor_job_nor_notice() {
    let app = app();
    let id = synced(&app, &["A1"]).await;
    refuse_jobs(&app).await;
    let history = count(&app, "SELECT count(*) FROM release_history").await;
    let mut notices = app.subscribe();

    let result = app.handle(id, Input::HuntRelease, Origin::User).await;

    assert!(matches!(result, Err(HandleError::Store(_))));
    assert_eq!(load(&app, id).await.hunt, HuntState::NotHunted);
    assert_eq!(
        count(&app, "SELECT count(*) FROM release_history").await,
        history
    );
    assert_eq!(drain(&mut notices), []);
}
