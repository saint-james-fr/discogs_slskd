//! M3-U3: the transfer monitor polls slskd and never writes SQL itself.

use std::sync::Arc;

use domain::{ReleaseBuilder, ReleaseId, Rollup, Timestamp, TransferId, TransferState};
use dss_core::App;
use dss_core::clock::ManualClock;
use dss_core::jobs::Origin;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{load_release, save_release, with_connection};
use dss_core::transfer::tick;
use dss_testkit::{FakeSlskd, MemorySecrets};

#[tokio::test]
async fn monitor_applies_slskd_progress_without_touching_sql_itself() {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(0)));
    let app = App::new(
        writer,
        Arc::clone(&clock) as Arc<dyn dss_core::clock::Clock>,
        Arc::new(MemorySecrets::default()),
    );
    let slskd = Arc::new(FakeSlskd::default());
    slskd.set_deferred_transfers(true);
    slskd.set_transfer_polls_to_complete(2);

    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer(
            "1:1",
            "1",
            "peer",
            TransferState::QueuedAtPeer {
                since: Timestamp(0),
            },
        )
        .source("peer", &["1"])
        .build()
        .unwrap();
    with_connection(&app, move |conn| {
        save_release(conn, None, &release).unwrap();
    })
    .await;

    slskd.register_deferred(
        &TransferId("1:1".into()),
        &"peer".into(),
        "Music\\peer\\Album\\01 Track 1.flac",
    );

    assert_eq!(
        tick(&app, slskd.as_ref(), Origin::Background)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        tick(&app, slskd.as_ref(), Origin::Background)
            .await
            .unwrap(),
        1
    );

    let filed = with_connection(&app, |conn| {
        load_release(conn, ReleaseId(1))
            .map(|release| release.map_or(0, |release| Rollup::of(&release).filed))
    })
    .await
    .unwrap();
    assert_eq!(filed, 0);
}

/// A release with one track requested from `peer-a`, and an equally good `peer-b` to fail over to.
#[expect(clippy::unwrap_used, reason = "test fixture")]
fn requested_from_one_peer() -> domain::Release {
    ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer("1:1", "1", "peer-a", TransferState::Requested)
        .source("peer-a", &["1"])
        .source("peer-b", &["1"])
        .build()
        .unwrap()
}

#[expect(clippy::unwrap_used, reason = "test fixture")]
async fn world(release: domain::Release) -> (App, Arc<ManualClock>, Arc<FakeSlskd>) {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(0)));
    let app = App::new(
        writer,
        Arc::clone(&clock) as Arc<dyn dss_core::clock::Clock>,
        Arc::new(MemorySecrets::default()),
    );
    with_connection(&app, move |conn| {
        save_release(conn, None, &release).unwrap();
    })
    .await;
    let slskd = Arc::new(FakeSlskd::default());
    (app, clock, slskd)
}

#[expect(clippy::unwrap_used, clippy::expect_used, reason = "test fixture")]
async fn view(app: &App) -> domain::Release {
    with_connection(app, |conn| {
        load_release(conn, ReleaseId(1))
            .unwrap()
            .expect("the release")
    })
    .await
}

#[tokio::test]
async fn a_transfer_slskd_forgot_is_failed_over_to_the_next_peer() {
    let (app, clock, slskd) = world(requested_from_one_peer()).await;
    // slskd was restarted (or never queued it): it has no record of this transfer at all.
    for _ in 0..3 {
        tick(&app, slskd.as_ref(), Origin::Background)
            .await
            .unwrap();
        clock.advance(std::time::Duration::from_secs(16));
    }

    let release = view(&app).await;
    assert_eq!(
        release.transfers.len(),
        1,
        "one transfer, now on the next source"
    );
    assert_eq!(
        release.transfers[0].peer.0, "peer-b",
        "the transfer moved to the other peer instead of sitting on a lost one"
    );
    assert!(
        release
            .sources
            .iter()
            .find(|source| source.peer.0 == "peer-a")
            .is_some_and(|source| source.rejected_at.is_some()),
        "the lost peer is not tried again for this release"
    );
}

#[tokio::test]
async fn a_transfer_stuck_in_requested_is_given_up_and_failed_over() {
    let (app, clock, slskd) = world(requested_from_one_peer()).await;
    slskd.hold_transfers_as_requested();
    slskd.register_deferred(
        &TransferId("1:1".into()),
        &"peer-a".into(),
        "Music\\peer-a\\Album\\01 Track 1.flac",
    );

    // First tick starts the clock on the request; the second is past the give-up limit.
    tick(&app, slskd.as_ref(), Origin::Background)
        .await
        .unwrap();
    clock.advance(std::time::Duration::from_secs(91));
    tick(&app, slskd.as_ref(), Origin::Background)
        .await
        .unwrap();

    let release = view(&app).await;
    assert_eq!(release.transfers[0].peer.0, "peer-b");
    assert!(
        release
            .sources
            .iter()
            .find(|source| source.peer.0 == "peer-a")
            .is_some_and(|source| source.rejected_at.is_some())
    );
}

#[tokio::test]
async fn a_request_job_still_queued_keeps_its_transfer_patient() {
    use domain::{JobPayload, PeerName};
    use dss_core::testing::enqueue;

    let (app, clock, slskd) = world(requested_from_one_peer()).await;
    // The click queued the request; a busy transfer group has not claimed it yet.
    with_connection(&app, |conn| {
        enqueue(
            conn,
            &JobPayload::RequestTransfers {
                release: ReleaseId(1),
                transfer: TransferId("1:1".into()),
                peer: PeerName("peer-a".into()),
                remote_path: "Music\\peer-a\\Album\\01 Track 1.flac".into(),
                size: 1,
            },
            Origin::User,
            Timestamp(0),
        )
        .unwrap();
    })
    .await;

    // Past the missing grace, past the 90-second requested limit: the request is still queued, so nothing is lost.
    for _ in 0..4 {
        tick(&app, slskd.as_ref(), Origin::Background)
            .await
            .unwrap();
        clock.advance(std::time::Duration::from_secs(31));
    }

    let release = view(&app).await;
    assert_eq!(
        release.transfers[0].peer.0, "peer-a",
        "a transfer whose request job has not run yet is not lost"
    );
    assert!(
        release
            .sources
            .iter()
            .all(|source| source.rejected_at.is_none()),
        "no source is rejected for a request that is still queued"
    );
}

/// One HTTP request per transfer, awaited in sequence, made a tick with hundreds of transfers take seconds. The
/// monitor polls them together instead; this is the regression test for the overlap.
#[tokio::test]
async fn transfer_polls_overlap_instead_of_running_one_at_a_time() {
    use std::time::Duration;

    const TRANSFERS: i64 = 32;
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(0)));
    let app = App::new(
        writer,
        Arc::clone(&clock) as Arc<dyn dss_core::clock::Clock>,
        Arc::new(MemorySecrets::default()),
    );
    with_connection(&app, |conn| {
        for id in 1..=TRANSFERS {
            let transfer = format!("{id}:1");
            let release = ReleaseBuilder::new(ReleaseId(id))
                .tracks(&["1"])
                .transfer(
                    &transfer,
                    "1",
                    "peer",
                    TransferState::InProgress { bytes: 1 },
                )
                .source("peer", &["1"])
                .build()
                .unwrap();
            save_release(conn, None, &release).unwrap();
        }
    })
    .await;

    let slskd = FakeSlskd::default();
    slskd.set_transfer_polls_to_complete(10);
    slskd.set_poll_pause(Duration::from_millis(50));
    for id in 1..=TRANSFERS {
        slskd.register_deferred(
            &TransferId(format!("{id}:1")),
            &"peer".into(),
            "Music\\peer\\a.flac",
        );
    }

    tick(&app, &slskd, Origin::Background).await.unwrap();

    assert!(
        slskd.max_polls_in_flight() > 1,
        "the monitor awaited one poll at a time (max in flight: {})",
        slskd.max_polls_in_flight()
    );
}
