//! Story 6.2's cancel (the M4 deferral): stopping a download leaves the track missing again and stops slskd
//! downloading it, so it can be queued from another source.

use domain::{History, ReleaseStatus};
use dss_testkit::{FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 2] = ["Paper Girl", "Microscopic"];

fn tender_buttons() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1])],
    )
}

/// A download that stays in flight, so the test can cancel it mid-transfer. The fake only defers a download it
/// already tracks, so the transfer is registered first, as the transfer-monitor tests do.
fn slow_download(w: &mut World, position: &str) {
    w.slskd().set_deferred_transfers(true);
    w.slskd().set_transfer_polls_to_complete(50);
    w.slskd().register_deferred(
        &domain::TransferId(format!("1:{position}")),
        &domain::PeerName("flac-full".into()),
        "",
    );
}

#[test]
fn cancelling_a_download_stops_it_and_frees_the_tracks() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());
    slow_download(&mut w, "1");
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    // Jobs only: the transfer monitor would finish the download before the test could cancel it.
    w.run_jobs_only();

    // One transfer is in flight.
    assert_eq!(
        w.view(id).summary.rollup.active_transfers,
        1,
        "the download is running"
    );

    w.user().cancel_transfers(id).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.active_transfers, 0,
        "nothing is in flight"
    );
    assert_eq!(view.summary.rollup.filed, 0, "and nothing was filed");
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the track is missing again, with its sources still known"
    );
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::TransfersCancelled)),
        "the timeline says the user stopped it"
    );
}

#[test]
fn cancelling_leaves_a_filed_track_alone() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // One track is filed first, then the second is queued and cancelled mid-transfer.
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).summary.rollup.filed, 1);
    slow_download(&mut w, "2");
    w.user().download_tracks(id, &["2"]).unwrap();
    w.run_jobs_only();
    w.user().cancel_transfers(id).unwrap();
    w.run_until_idle();

    assert_eq!(
        w.view(id).summary.rollup.filed,
        1,
        "cancelling never unfiles a track already in the library"
    );
}

#[test]
fn cancelling_with_nothing_running_is_refused() {
    let mut w = World::new();
    let id = w.sync(&tender_buttons());

    let result = w.user().cancel_transfers(id);

    assert!(
        result.is_err(),
        "there is nothing to cancel on an untouched release"
    );
}
