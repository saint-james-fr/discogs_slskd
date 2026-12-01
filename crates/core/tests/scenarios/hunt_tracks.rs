//! P8: a missing track keeps hunting on its own, waiting longer between tries, until a source covers it.

use std::time::Duration;

use domain::search::SharedFile;
use domain::{JobPayload, ReleaseStatus, Timestamp, TrackHunt};
use dss_testkit::{DiscogsRelease, FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Arc Of A Journey"];

fn tender_buttons() -> DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1]), ("3", TRACKS[2])],
    )
}

/// Outside the album folder, so a release search cannot match the gap track. 210 s is Discogs' length, which
/// the track-search length gate checks.
fn elsewhere() -> SharedFile {
    SharedFile {
        path: format!("Music\\Broadcast\\03 {}.flac", TRACKS[2]),
        size: 28_000_000,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(210),
        locked: false,
    }
}

fn partial_only(w: &mut World) {
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
}

#[test]
fn a_missing_track_is_searched_again_after_its_wait() {
    let mut w = World::new();
    partial_only(&mut w);
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );

    let hunt = w.view(id).tracks[2].hunt.expect("the missing track waits");
    assert_eq!(hunt.misses, 1);
    assert_eq!(w.run_until_idle(), [], "nothing runs while it waits");

    // A moment before the wait ends runs nothing; once it ends, the wait queues the next search.
    let almost = TrackHunt::gap(1)
        .checked_sub(Duration::from_secs(1))
        .expect("the first gap is longer than a second");
    w.advance(almost);
    assert_eq!(w.run_until_idle(), [], "the wait is not over yet");

    w.advance(Duration::from_secs(2));
    assert_eq!(
        w.run_until_idle(),
        [JobPayload::TrackSearch {
            release: id,
            track: "3".into()
        }],
        "the wait ends and the track is searched again"
    );
    assert_eq!(
        w.view(id).tracks[2].hunt.map(|hunt| hunt.misses),
        Some(2),
        "the second miss is recorded"
    );
}

#[test]
fn a_search_that_finds_the_track_ends_its_wait() {
    let mut w = World::new();
    partial_only(&mut w);
    w.slskd()
        .add_peer(FakePeer::new("single").file(elsewhere()));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.tracks[2].hunt, None,
        "a source holds it, so there is nothing left to search"
    );
    assert!(
        view.candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "single"),
        "the track-search source is on the release"
    );
    assert_eq!(w.run_until_idle(), []);
}

#[test]
fn the_wait_survives_a_restart() {
    let mut w = World::new();
    partial_only(&mut w);
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    let before = w.view(id).tracks[2].hunt.expect("waiting");

    // The app comes back: the wait is read from the store, not remembered in memory.
    w.launch();
    assert_eq!(w.view(id).tracks[2].hunt, Some(before));
    assert_eq!(
        w.run_until_idle(),
        [],
        "the restart does not search before the wait ends"
    );
}

#[test]
fn search_now_runs_while_the_track_waits() {
    let mut w = World::new();
    partial_only(&mut w);
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert!(w.view(id).tracks[2].hunt.is_some());

    w.user().search_now(id, "3").unwrap();
    assert_eq!(
        w.run_until_idle(),
        [JobPayload::TrackSearch {
            release: id,
            track: "3".into()
        }],
        "the user's click skips the wait"
    );
}

#[test]
fn unticking_a_missing_track_stops_its_loop() {
    let mut w = World::new();
    partial_only(&mut w);
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    let waiting_until = w.view(id).tracks[2].hunt.expect("waiting").next_try_at;

    w.user().untick(id, "3").unwrap();
    assert_eq!(
        w.view(id).tracks[2].hunt,
        None,
        "an unwanted track is not hunted"
    );

    // Past the instant the loop would have fired.
    w.set_now(Timestamp(waiting_until.0 + 1));
    assert_eq!(w.run_until_idle(), [], "the unticked track is not searched");
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the two wanted tracks remain missing; only the unticked one left the hunt"
    );
}
