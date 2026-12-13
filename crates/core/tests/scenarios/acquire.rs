//! M3: hunt → download best → filed (story 6.2, traceability `full_album_filed`).

use domain::{History, JobPayload, ReleaseStatus};
use dss_testkit::{DiscogsRelease, FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
// Distinct titles so `library_stem` does not treat every file as the same track ("Track 1" → "track").
const TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Arc Of A Journey"];

fn tender_buttons() -> DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1]), ("3", TRACKS[2])],
    )
}

#[test]
fn full_album_filed() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );

    w.user().download_best(id).unwrap();
    let ran = w.run_until_idle();
    assert_eq!(
        ran.len(),
        7,
        "three queue jobs, three file jobs, and the cover pass"
    );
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
    assert!(
        ran.iter()
            .filter(|job| matches!(job, JobPayload::CoverArt { .. }))
            .count()
            == 1,
        "the completed folder asks for its cover once"
    );

    let view = w.view(id);
    assert_eq!(view.summary.rollup.status(), ReleaseStatus::Complete);
    assert_eq!(view.summary.rollup.filed, 3);
    assert_eq!(view.summary.rollup.wanted_missing, 0);
    assert!(view.tracks.iter().all(|track| track.outcome.is_filed()));

    let album = w.library_root().join("Broadcast - Tender Buttons");
    let files = w.library_files();
    assert_eq!(files.len(), 3, "one library file per track: {files:?}");
    assert!(files.iter().all(|path| path.starts_with(&album)));
}

#[test]
fn cherry_pick_queues_only_wanted() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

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
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 1);
    assert_eq!(view.summary.rollup.wanted_missing, 2);
}

#[test]
fn a_partial_download_still_asks_for_the_cover() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    let ran = w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.wanted_missing, 2);
    assert!(
        ran.iter()
            .any(|job| matches!(job, JobPayload::CoverArt { .. })),
        "the folder asks for its cover while the album is still incomplete: a missing track must not leave it \
         artless"
    );
}

#[test]
fn stalled_track_moves_to_next_source() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    w.slskd().fail_downloads_from("flac-full");
    let id = w.sync(&tender_buttons());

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
    let id = w.sync(&tender_buttons());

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
    let title = TRACKS[usize::try_from(number).expect("position") - 1];
    format!("{folder}\\{number:02} {title}.{ext}")
}

#[test]
fn mix_from_two_candidates() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-a").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("mp3-b").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = w.sync(&tender_buttons());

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
fn full_disk_holds_transfers() {
    use dss_core::library::GB_BYTES;

    let mut w = World::new();
    w.set_disk_free_bytes(GB_BYTES);
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_best(id).unwrap();
    w.run_until_idle();

    assert_eq!(w.view(id).summary.rollup.filed, 0);
    assert!(w.library_files().is_empty());
}

#[test]
fn volume_unmount_fails_nothing_then_heals() {
    use std::time::Duration;

    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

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
    let id = w.sync(&tender_buttons());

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

/// S2's download half: a `SizeCheckFailed` transfer is a failover, not a retry.
///
/// The check itself is proven where a real file exists (`library_size_check`): the fake library keeps bytes in memory,
/// so the probe — which reads a file header — cannot run against it. What this proves is the *consequence*, which is
/// what row S2 promises: the same `FailureReason` slskd's own verdict produces moves the track to the next source and
/// takes the peer out of the list, so the app never retries the same wrong bytes.
#[test]
fn truncated_file_fails_over() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("aaa-truncated").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    w.slskd()
        .add_peer(FakePeer::new("zzz-good").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_jobs_only();

    // A transfer that stays in flight, then the size failure filing would report. The fake only defers a download it
    // already tracks, so register it first (as the cancel scenario does) and run jobs only, so the monitor does not
    // finish it underneath the test.
    w.slskd().set_deferred_transfers(true);
    w.slskd().set_transfer_polls_to_complete(50);
    w.slskd().register_deferred(
        &domain::TransferId("1:1".into()),
        &domain::PeerName("aaa-truncated".into()),
        "",
    );
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_jobs_only();
    assert!(
        !w.view(id).active_transfers.is_empty(),
        "a transfer is in flight: {:?}",
        w.view(id).active_transfers
    );
    w.handle(
        id,
        domain::Input::TransferObserved {
            transfer: domain::TransferId("1:1".into()),
            state: domain::TransferState::Failed(domain::FailureReason::SizeCheckFailed),
        },
        dss_core::jobs::Origin::Background,
    )
    .unwrap();
    w.run_until_idle();

    assert!(
        w.history(id).iter().any(|entry| matches!(
            entry,
            History::FailedOver { position, .. } if position.0 == "1"
        )),
        "the track moved to the other peer: {:?}",
        w.history(id)
    );
    assert!(
        !w.view(id)
            .candidates
            .iter()
            .any(|candidate| candidate.peer.0 == "aaa-truncated"),
        "and the peer that sent the wrong file is no longer offered"
    );
}

#[test]
fn the_plan_picks_the_best_file_per_track_and_runs_as_shown() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-partial").sharing_album(
            TENDER_BUTTONS,
            &TRACKS[..2],
            "flac",
        ));
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.plan
            .picks
            .iter()
            .map(|pick| (pick.position.0.as_str(), pick.peer.0.as_str()))
            .collect::<Vec<_>>(),
        [
            ("1", "flac-partial"),
            ("2", "flac-partial"),
            ("3", "mp3-full")
        ],
        "the partial FLAC supplies what it has; the complete MP3 supplies the rest"
    );
    assert!(view.plan.left_out.is_empty());
    let partial = view
        .candidates
        .iter()
        .find(|candidate| candidate.peer.0 == "flac-partial")
        .expect("the partial folder is offered");
    assert!(partial.tracks[0].is_some() && partial.tracks[2].is_none());
    assert_eq!(partial.extras, 0);

    // Queue exactly what the page shows: the plan is the payload.
    let picks: Vec<(String, String, String)> = view
        .plan
        .picks
        .iter()
        .map(|pick| {
            (
                pick.position.0.clone(),
                pick.peer.0.clone(),
                pick.remote_path.clone(),
            )
        })
        .collect();
    w.user().queue_mix(id, &picks).unwrap();
    w.run_until_idle();

    assert_eq!(w.view(id).summary.rollup.filed, 3);
}

/// A file that arrives but cannot be read (the tagger could not parse or repair the container) is a source
/// failure, not a download to repeat: the track fails over — or waits on its retry ladder — and the peer is
/// rejected for the release. This is the other half of #68's filing-under-load report.
#[test]
fn an_unusable_file_fails_over_instead_of_being_downloaded_again() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // The bytes arrive, but the library cannot read the container.
    w.tagger().fail_with(std::io::ErrorKind::InvalidData);
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 0, "nothing was filed");
    assert!(
        view.candidates.is_empty(),
        "the source's file is unusable, so the peer is rejected for this release"
    );
    assert!(
        view.active_transfers.is_empty(),
        "the failed transfer is not left active"
    );
    let track = view
        .tracks
        .iter()
        .find(|track| track.position.0 == "1")
        .expect("the track exists");
    assert!(
        track.retry.is_some_and(|retry| retry.next_try_at.is_some()),
        "the track waits on the retry ladder instead of being downloaded again"
    );
}
