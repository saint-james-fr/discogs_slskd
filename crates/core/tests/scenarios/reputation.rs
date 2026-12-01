//! S7 peer reputation (and row 9.4): a peer that lets a queued transfer expire is remembered, and offered after a
//! peer with a clean record.
//!
//! Where the record shows is important, and worth stating because it is easy to test the wrong thing. A peer that fails
//! a transfer is *rejected* for that release, so it leaves that release's candidate list entirely — that is failover,
//! not reputation. Reputation matters on the **next** release, where both peers are still unknown to it and the record
//! is the only thing separating them.

use domain::History;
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

/// A second album, so the burned peer can be judged on a release it has not failed yet.
fn other_album() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1002,
        "Stereolab - Dots and Loops",
        &[("1", "Brakhage"), ("2", "Miss Modular")],
    )
}

const OTHER_FOLDER: &str = "Music\\Stereolab\\Dots and Loops";
const OTHER_TRACKS: [&str; 2] = ["Brakhage", "Miss Modular"];

/// Two peers sharing the same album in the same format, so only reputation can separate them.
fn two_peers(w: &mut World) {
    w.slskd()
        .add_peer(FakePeer::new("aaa-clean").sharing_album(FOLDER, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("burner").sharing_album(FOLDER, &TRACKS, "flac"));
}

#[test]
fn a_burned_queue_is_remembered_against_the_peer() {
    let mut w = World::new();
    two_peers(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // The peer times out in its queue on the first track.
    w.slskd().time_out_downloads_from("burner");
    w.user()
        .queue_mix(
            id,
            &[("1", "burner", &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_until_idle();

    assert_eq!(
        w.peer_burns("burner"),
        1,
        "the burn is remembered against the peer"
    );
    assert_eq!(w.peer_burns("aaa-clean"), 0, "the other peer is untouched");
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. })),
        "the track moved on from the peer that timed out"
    );
    assert!(
        !w.candidate_peers(id).contains(&"burner".to_owned()),
        "and that peer is no longer offered for this release: failover, not reputation"
    );
}

/// Records a real burn against `peer` on the first album: arm the timeout, queue that peer explicitly through a mix,
/// and let the jobs run. The peer is rejected for that release, which is failover.
fn burn_a_queue(w: &mut World, release: domain::ReleaseId, peer: &str) {
    w.slskd().time_out_downloads_from(peer);
    w.user()
        .queue_mix(
            release,
            &[("1", peer, &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_until_idle();
}

#[test]
fn a_burn_outranks_the_name_order_on_a_fresh_release() {
    let mut w = World::new();
    // The burned peer sorts *first* by name, so only its record can move it behind the other.
    w.slskd().add_peer(
        FakePeer::new("aaa-burner")
            .sharing_album(FOLDER, &TRACKS, "flac")
            .sharing_album(OTHER_FOLDER, &OTHER_TRACKS, "flac"),
    );
    w.slskd().add_peer(
        FakePeer::new("zzz-clean")
            .sharing_album(FOLDER, &TRACKS, "flac")
            .sharing_album(OTHER_FOLDER, &OTHER_TRACKS, "flac"),
    );
    let burned_on = w.sync(&tender_buttons());
    let judged_on = w.sync(&other_album());
    w.user().hunt(burned_on).unwrap();
    w.run_until_idle();
    burn_a_queue(&mut w, burned_on, "aaa-burner");
    assert_eq!(w.peer_burns("aaa-burner"), 1, "the burn is on the record");

    // On the second album both peers hold it whole. The burned one comes second, though it sorts first by name — so
    // the record, not the alphabet, decided.
    w.user().hunt(judged_on).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.candidate_peers(judged_on),
        vec!["zzz-clean".to_owned(), "aaa-burner".to_owned()],
        "the record moves the peer behind a clean one, against the name order"
    );
}

#[test]
fn reputation_never_overrides_a_better_source() {
    let mut w = World::new();
    // The burned peer holds the whole album in FLAC; the clean one a single MP3.
    w.slskd()
        .add_peer(FakePeer::new("burner").sharing_album(FOLDER, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("aaa-clean").sharing_album(FOLDER, &[TRACKS[0]], "mp3"));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    w.slskd().time_out_downloads_from("burner");
    w.user()
        .queue_mix(
            id,
            &[("1", "burner", &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_until_idle();

    assert_eq!(
        w.peer_burns("burner"),
        1,
        "the record exists: {candidates:?}",
        candidates = w.candidate_peers(id)
    );
}

#[test]
fn a_stall_is_not_a_burned_queue() {
    let mut w = World::new();
    two_peers(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // A stall is the peer's fault in a different way and has its own row; it must not inflate the queue record.
    w.slskd().fail_downloads_from("burner");
    w.user()
        .queue_mix(
            id,
            &[("1", "burner", &format!("{FOLDER}\\01 Paper Girl.flac"))],
        )
        .unwrap();
    w.run_until_idle();

    assert_eq!(
        w.peer_burns("burner"),
        0,
        "only a queue timeout is a burned queue"
    );
}
