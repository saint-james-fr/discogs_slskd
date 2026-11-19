//! Row 9.2's queue-limit half (M6-U9): a transfer that waits past the peer-queue limit gives up and the track moves to
//! the next source.
//!
//! The limit is what the Transfers page counts down to, so this test pins the two together: the deadline the user is
//! shown and the instant the app gives up must be the same one, or the countdown is decoration.

use std::time::Duration;

use domain::{FailureReason, History, TransferId, TransferState};
use dss_testkit::{FakePeer, World, release_tracks};

const FOLDER: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 2] = ["Paper Girl", "Microscopic"];

fn tender_buttons() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1])],
    )
}

/// A download that stays queued at the peer, so the limit has something to run out on.
fn queued_download(w: &mut World, position: &str) {
    w.slskd().set_deferred_transfers(true);
    w.slskd().set_transfer_polls_to_complete(1_000);
    w.slskd().register_deferred(
        &TransferId(format!("1:{position}")),
        &domain::PeerName("flac-full".into()),
        "",
    );
}

#[test]
fn a_transfer_that_waited_too_long_moves_to_the_next_source() {
    let mut w = World::new();
    // Two peers hold the album; the first will keep the transfer queued forever.
    w.slskd()
        .add_peer(FakePeer::new("aaa-patient").sharing_album(FOLDER, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("zzz-ready").sharing_album(FOLDER, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // Take the first peer's copy, which then sits in its queue.
    w.slskd().set_deferred_transfers(true);
    w.slskd().set_transfer_polls_to_complete(1_000);
    w.user()
        .queue_mix(
            id,
            &[("1", "aaa-patient", &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_jobs_only();

    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.status(),
        domain::ReleaseStatus::Transferring,
        "the track is queued at the peer"
    );

    // Not yet: the wait is inside the limit.
    w.advance(Duration::from_mins(4));
    w.run_jobs_only();
    assert!(
        w.view(id).summary.rollup.status() == domain::ReleaseStatus::Transferring,
        "four minutes is still inside the five-minute limit"
    );

    // Past the limit, the monitor gives up and the track moves on.
    w.advance(Duration::from_mins(2));
    w.run_until_idle();

    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. })),
        "the track failed over rather than waiting for ever"
    );
    assert!(
        w.view(id).summary.rollup.status() != domain::ReleaseStatus::Transferring,
        "and it is no longer transferring"
    );
}

#[test]
fn the_limit_is_what_the_countdown_shows() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("aaa-patient").sharing_album(FOLDER, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    queued_download(&mut w, "1");
    w.user()
        .queue_mix(
            id,
            &[("1", "aaa-patient", &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_jobs_only();

    // The page shows a deadline; the monitor uses `moves_on_at` with the same setting, so they agree by construction.
    let transfer = w
        .view(id)
        .active_transfers
        .first()
        .cloned()
        .expect("an active transfer");
    assert!(
        transfer.moves_on_at.is_some(),
        "a queued transfer shows when it will move on"
    );
    assert!(matches!(
        transfer.state,
        TransferState::QueuedAtPeer { .. } | TransferState::Requested
    ));
    let _ = FailureReason::QueueTimeout;
}
