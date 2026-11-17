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
