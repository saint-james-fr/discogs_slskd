//! `handle` and `sync_release`: one transaction per input, one notice per committed change.
#![cfg(test)]

use std::sync::Arc;
use std::time::Duration;

use domain::{
    DiscogsId, HuntState, Input, Position, Rejected, ReleaseId, Scope, SyncedRelease, SyncedTrack,
    Timestamp,
};
use dss_core::clock::ManualClock;
use dss_core::jobs::Origin;
use dss_core::release::{HandleError, load_release};
use dss_core::store::{Writer, open_in_memory};
use dss_core::{App, Notice};
use tokio::sync::broadcast::Receiver;

fn app() -> App {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    App::new(writer, Arc::new(ManualClock::new(Timestamp(1_000_000))))
}

fn synced(discogs: i64, positions: &[&str]) -> SyncedRelease {
    SyncedRelease {
        discogs: DiscogsId(discogs),
        artist: "Artist".into(),
        title: "Album".into(),
        scope: Scope::Collection,
        tracks: positions
            .iter()
            .map(|position| SyncedTrack {
                position: (*position).into(),
                title: format!("Track {position}"),
                duration: Some(Duration::from_secs(200)),
            })
            .collect(),
    }
}

fn drain(notices: &mut Receiver<Notice>) -> Vec<Notice> {
    std::iter::from_fn(|| notices.try_recv().ok()).collect()
}

async fn count(app: &App, sql: &'static str) -> i64 {
    app.writer()
        .call(move |conn| conn.query_row(sql, [], |row| row.get(0)))
        .await
        .unwrap()
        .unwrap()
}

#[tokio::test]
async fn first_sync_creates_the_release_and_announces_it_once() {
    let app = app();
    let mut notices = app.subscribe();

    let id = app
        .sync_release(synced(42, &["A1", "A2"]), Origin::Auto)
        .await
        .unwrap();

    let release = app
        .writer()
        .call(move |conn| load_release(conn, id))
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert!(release.tracks.iter().all(|track| track.wanted));
    assert_eq!(drain(&mut notices), [Notice::ReleaseChanged(id)]);
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
}

#[tokio::test]
async fn an_identical_resync_writes_and_announces_nothing() {
    let app = app();
    let id = app
        .sync_release(synced(42, &["A1"]), Origin::Auto)
        .await
        .unwrap();
    let mut notices = app.subscribe();

    let again = app
        .sync_release(synced(42, &["A1"]), Origin::Auto)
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
        .sync_release(synced(42, &["A1"]), Origin::Auto)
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
        .sync_release(synced(42, &["A1"]), Origin::Auto)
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
async fn a_failure_while_enqueuing_leaves_neither_state_nor_job_nor_notice() {
    let app = app();
    let id = app
        .sync_release(synced(42, &["A1"]), Origin::Auto)
        .await
        .unwrap();
    app.writer()
        .call(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER jobs_refuse BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'disk full'); END",
            )
        })
        .await
        .unwrap()
        .unwrap();
    let mut notices = app.subscribe();

    let result = app.handle(id, Input::HuntRelease, Origin::User).await;

    assert!(matches!(result, Err(HandleError::Store(_))));
    let release = app
        .writer()
        .call(move |conn| load_release(conn, id))
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(release.hunt, HuntState::NotHunted);
    assert_eq!(count(&app, "SELECT count(*) FROM release_history").await, 1);
    assert_eq!(drain(&mut notices), []);
}
