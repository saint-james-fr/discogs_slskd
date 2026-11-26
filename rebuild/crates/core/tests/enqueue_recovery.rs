//! Crash between slskd enqueue and `handle`: a retried request job stays idempotent (M3-U4).

use std::sync::Arc;

use domain::{JobPayload, ReleaseBuilder, ReleaseId, Timestamp, TransferId, TransferState};
use dss_core::App;
use dss_core::clock::ManualClock;
use dss_core::jobs::{ClaimedJob, Origin};
use dss_core::library::{SharedVolumeSpace, UnknownVolumeSpace};
use dss_core::settings::Folders;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{load_release, save_release, with_connection};
use dss_core::transfer::run_request_transfer;
use dss_core::volumes::{AlwaysReadable, Volumes};
use dss_testkit::{FakeSlskd, MemorySecrets};
use tempfile::TempDir;

#[tokio::test]
async fn request_transfer_job_is_idempotent_when_retried() {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(1_000_000)));
    let app = App::new(writer, clock, Arc::new(MemorySecrets::default()));
    let slskd = Arc::new(FakeSlskd::default());
    slskd.set_deferred_transfers(true);

    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .transfer("1:1", "1", "peer", TransferState::Requested)
        .source("peer", &["1"])
        .build()
        .unwrap();
    with_connection(&app, move |conn| {
        save_release(conn, None, &release).unwrap();
    })
    .await;
    let tmp = TempDir::new().unwrap();
    let downloads = tmp.path().join("downloads");
    let incomplete = tmp.path().join("incomplete");
    let library = tmp.path().join("library");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::create_dir_all(&incomplete).unwrap();
    std::fs::create_dir_all(&library).unwrap();
    app.save_folders(Folders {
        downloads,
        incomplete,
        library,
    })
    .await
    .unwrap();
    let space: SharedVolumeSpace = Arc::new(UnknownVolumeSpace);
    let volumes: &dyn Volumes = &AlwaysReadable;

    let payload = JobPayload::RequestTransfers {
        release: ReleaseId(1),
        transfer: TransferId("1:1".into()),
        peer: "peer".into(),
        remote_path: "Music\\peer\\Album\\01 Track.flac".into(),
        size: 47_000_000,
    };
    let job = |attempt: u32| ClaimedJob {
        id: dss_core::jobs::JobId(1),
        attempt,
        payload: payload.clone(),
        origin: Origin::User,
    };

    run_request_transfer(
        &app,
        slskd.as_ref(),
        volumes,
        space.as_ref(),
        &job(1),
        &payload,
    )
    .await
    .unwrap();
    run_request_transfer(
        &app,
        slskd.as_ref(),
        volumes,
        space.as_ref(),
        &job(2),
        &payload,
    )
    .await
    .unwrap();

    let transfers = with_connection(&app, |conn| {
        load_release(conn, ReleaseId(1)).map(|release| release.map(|r| r.transfers.len()))
    })
    .await
    .unwrap();
    assert_eq!(transfers, Some(1));
}
