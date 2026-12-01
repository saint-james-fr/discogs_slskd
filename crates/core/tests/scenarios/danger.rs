//! Story 14.5's danger zone: the three "stop it now" actions, each on the whole app rather than one release.
//!
//! The promise the page makes is narrow and worth testing exactly: nothing in the library is deleted, a cleared hunt
//! keeps its sources, and a cancelled download leaves its track missing and re-queueable. The actions are the same
//! `decide` inputs the release page sends, so what is proved here is the *reach* — that they find every release that
//! needs stopping, and stop at the ones that do not.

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

fn also_held() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1002,
        "Broadcast - The Noise Made by People",
        &[("1", "Long Was the Year"), ("2", "Unchanging Window")],
    )
}

fn peers(w: &mut World) {
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("flac-other").sharing_album(
            "Music\\Broadcast\\The Noise Made by People",
            &["Long Was the Year", "Unchanging Window"],
            "flac",
        ));
}

/// A download that stays in flight, so a cancel has something to cancel.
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
fn clearing_the_search_queue_stops_every_hunt_and_keeps_what_it_found() {
    let mut w = World::new();
    peers(&mut w);
    let first = w.sync(&tender_buttons());
    let second = w.sync(&also_held());
    w.user().hunt(first).unwrap();
    w.user().hunt(second).unwrap();
    w.run_until_idle();

    let stopped = w.user().clear_hunts().unwrap();

    assert_eq!(stopped.hunts, 2, "both hunts were cleared");
    assert!(!stopped.automation_off, "clearing hunts touches no setting");
    assert!(stopped.failures.is_empty(), "{:?}", stopped.failures);
    for id in [first, second] {
        let view = w.view(id);
        assert!(
            !view.summary.rollup.hunting,
            "release {} is no longer hunting",
            id.0
        );
        assert!(
            view.summary.rollup.sources > 0,
            "the sources it found are kept, so hunting again costs no search"
        );
        assert_eq!(
            view.summary.rollup.status(),
            ReleaseStatus::NotHunted,
            "the hunt is over, so the release is back to not hunted"
        );
        assert!(
            w.history(id)
                .iter()
                .any(|entry| matches!(entry, History::HuntStopped)),
            "the timeline says the user stopped it"
        );
    }
}

#[test]
fn clearing_the_search_queue_leaves_a_finished_release_alone() {
    let mut w = World::new();
    peers(&mut w);
    let done = w.sync(&tender_buttons());
    w.user().hunt(done).unwrap();
    w.run_until_idle();
    w.user().download_best(done).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(done).summary.rollup.status(),
        ReleaseStatus::Complete
    );

    let stopped = w.user().clear_hunts().unwrap();

    assert!(
        stopped.nothing(),
        "a release that is not hunting is not stopped, and its files stay"
    );
    assert_eq!(
        w.view(done).summary.rollup.filed,
        2,
        "nothing in the library was touched"
    );
}

#[test]
fn cancelling_all_downloads_stops_every_transfer_in_flight() {
    let mut w = World::new();
    peers(&mut w);
    let id = w.sync(&tender_buttons());
    slow_download(&mut w, "1");
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    // Jobs only: the transfer monitor would finish the download before the test could cancel it.
    w.run_jobs_only();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::Transferring,
        "the transfer is in flight"
    );

    let stopped = w.user().cancel_all_transfers().unwrap();

    assert_eq!(stopped.transfers, 1);
    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the track is missing again, with its sources still known"
    );
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::TransfersCancelled)),
        "the timeline records the cancel"
    );
}

#[test]
fn stopping_automation_turns_the_stages_off_and_clears_the_queue() {
    let mut w = World::new();
    peers(&mut w);
    let id = w.sync(&tender_buttons());
    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            auto_transfer: true,
            ..Default::default()
        })
        .unwrap();
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let stopped = w.user().stop_automation(false).unwrap();

    assert!(
        stopped.automation_off,
        "the stages were on, so they were turned off"
    );
    assert_eq!(stopped.hunts, 1);
    assert_eq!(
        stopped.transfers, 0,
        "cancelling downloads was not asked for"
    );
    let preferences = w.settings().settings.preferences;
    assert!(!preferences.auto_search && !preferences.auto_transfer);
    assert!(
        w.view(id).summary.rollup.sources > 0 && !w.view(id).summary.rollup.hunting,
        "the queue is cleared"
    );
}

#[test]
fn stopping_automation_can_cancel_downloads_in_the_same_step() {
    let mut w = World::new();
    peers(&mut w);
    let id = w.sync(&tender_buttons());
    slow_download(&mut w, "1");
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_jobs_only();

    let stopped = w.user().stop_automation(true).unwrap();

    assert_eq!(
        stopped.transfers, 1,
        "the download went with the automation"
    );
    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::NotHunted,
        "the track is missing again, and the hunt that was cleared with it stays cleared"
    );
    assert!(
        view.summary.rollup.wanted_missing > 0,
        "the track is not in the library"
    );
}

#[test]
fn stopping_automation_when_nothing_is_running_says_so() {
    let mut w = World::new();
    w.sync(&tender_buttons());
    // Nothing hunted, and the stages were never on.

    let stopped = w.user().stop_automation(false).unwrap();

    assert!(
        stopped.nothing(),
        "there was nothing to stop, which the page says instead of claiming it did something"
    );
}
