//! M3: hunt → download best → filed (story 6.2, traceability `full_album_filed`).

use domain::{History, JobPayload, ReleaseStatus};
use dss_testkit::{FakePeer, World, release};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Track 1", "Track 2", "Track 3"];

#[test]
fn full_album_filed() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );

    w.user().download_best(id).unwrap();
    let ran = w.run_until_idle();
    assert_eq!(ran.len(), 6, "three queue jobs, three file jobs");
    assert!(
        ran.iter()
            .filter(|job| matches!(job, JobPayload::RequestTransfers { .. }))
            .count()
            == 3
    );
    assert!(
        ran.iter()
            .filter(|job| matches!(job, JobPayload::FileTrack { .. }))
            .count()
            == 3
    );

    let view = w.view(id);
    assert_eq!(view.summary.rollup.status(), ReleaseStatus::Complete);
    assert_eq!(view.summary.rollup.filed, 3);
    assert_eq!(view.summary.rollup.wanted_missing, 0);
    assert!(view.tracks.iter().all(|track| track.outcome.is_filed()));
}

#[test]
fn cherry_pick_queues_only_wanted() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().untick(id, "3").unwrap();

    w.user().download_tracks(id, &["1", "2"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 2);
    assert_eq!(view.summary.rollup.wanted_missing, 0);
    assert!(
        view.tracks
            .iter()
            .find(|track| track.position.0 == "3")
            .is_some_and(|track| !track.outcome.is_filed())
    );
}

#[test]
fn cherry_pick_skips_unselected_wanted_tracks() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 1);
    assert_eq!(view.summary.rollup.wanted_missing, 2);
}

#[test]
fn stalled_track_moves_to_next_source() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    w.slskd().fail_downloads_from("flac-full");
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["2"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 1);
    assert_eq!(view.candidates[0].peer.0, "mp3-full");
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. }))
    );
}

#[test]
fn offline_peer_skipped_then_retried() {
    use std::time::Duration;

    use dss_core::peers::DEFAULT_OFFLINE_SKIP_MS;

    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    w.slskd().offline_downloads_from("flac-full");
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).summary.rollup.filed, 1);
    assert_eq!(w.view(id).candidates[0].peer.0, "mp3-full");

    w.user().download_tracks(id, &["2"]).unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).candidates[0].peer.0, "mp3-full");

    w.advance(Duration::from_millis(DEFAULT_OFFLINE_SKIP_MS + 1));
    w.slskd().allow_downloads_from("flac-full");
    w.user().download_tracks(id, &["3"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 3);
    assert_eq!(view.candidates[0].peer.0, "flac-full");
}

fn sharing_path(folder: &str, position: &str, ext: &str) -> String {
    let number: u32 = position.parse().expect("position");
    format!("{folder}\\{number:02} Track {number}.{ext}")
}

#[test]
fn mix_from_two_candidates() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-a").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-b").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).candidates.len(), 2);

    w.user()
        .queue_mix(
            id,
            &[
                ("1", "flac-a", &sharing_path(TENDER_BUTTONS, "1", "flac")),
                ("2", "mp3-b", &sharing_path(TENDER_BUTTONS, "2", "mp3")),
                ("3", "mp3-b", &sharing_path(TENDER_BUTTONS, "3", "mp3")),
            ],
        )
        .unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 3);
    assert!(
        view.candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "flac-a")
    );
    assert!(
        view.candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "mp3-b")
    );
}

#[test]
fn volume_unmount_fails_nothing_then_heals() {
    use std::time::Duration;

    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.set_volumes_readable(false);
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 0);
    assert!(
        !w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::FailedOver { .. })),
        "volume offline pauses filing; it must not fail over to another source"
    );

    w.set_volumes_readable(true);
    w.advance(Duration::from_secs(31));
    w.run_until_idle();

    assert_eq!(w.view(id).summary.rollup.filed, 1);
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, History::TrackFiled { position } if position.0 == "1"))
    );
}

#[test]
fn refusal_from_sharers_only_peer() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-sharer").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd().add_peer(
        FakePeer::new("flac-gatekeeper")
            .sharing_album(TENDER_BUTTONS, &TRACKS, "flac")
            .speed(5_000_000),
    );
    let id = w.sync(&release(
        1001,
        "Broadcast - Tender Buttons",
        &["1", "2", "3"],
    ));

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(w.view(id).candidates[0].peer.0, "flac-gatekeeper");

    w.slskd().refuse_non_sharers_from("flac-gatekeeper");
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 1);
    assert_eq!(view.candidates[0].peer.0, "flac-sharer");
    assert_eq!(
        view.candidates.last().map(|c| c.peer.0.as_str()),
        Some("flac-gatekeeper")
    );
}
