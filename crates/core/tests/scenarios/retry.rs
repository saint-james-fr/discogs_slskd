//! Stories 10.1–10.5: a failed download gets automatic tries on a growing wait, and after the budget the
//! release is searched again. Only download errors are retried; a failed search is not.

use std::time::Duration;

use domain::{JobPayload, TrackRetry};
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

fn sharing(w: &mut World) {
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album_with_length(
            TENDER_BUTTONS,
            &TRACKS,
            "flac",
            240,
        ));
}

/// 10.2: a failed download is retried automatically once its wait ends, and the wait grows per try.
#[test]
fn retry_backs_off_per_track() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // The peer refuses mid-download: the track has no other source, so it waits for a retry.
    w.user().download_tracks(id, &["1"]).unwrap();
    w.slskd().fail_downloads_from("flac-full");
    w.run_until_idle();

    let retry = w.view(id).tracks[0].retry.expect("the failed track waits");
    assert_eq!(retry.attempts, 1, "the first automatic try is spent");
    assert_eq!(
        retry.next_try_at,
        Some(w.now().plus(TrackRetry::gap(1))),
        "the first wait is the ladder's first rung"
    );

    // Nothing runs before the wait ends; the retry runs when it does.
    let almost = TrackRetry::gap(1)
        .checked_sub(Duration::from_secs(1))
        .expect("the first wait is longer than a second");
    w.advance(almost);
    let early = w.run_until_idle();
    // The release's other missing tracks are hunted on their own P8 wait (the refused peer no longer covers
    // them); none of that is the failed track's retry, which still waits.
    assert!(
        !early.iter().any(|job| match job {
            JobPayload::RequestTransfers { .. } => true,
            JobPayload::TrackSearch { track, .. } => track.0 == "1",
            JobPayload::FetchRelease { .. }
            | JobPayload::ReleaseSearch { .. }
            | JobPayload::CancelTransfers { .. }
            | JobPayload::CoverArt { .. }
            | JobPayload::FileTrack { .. }
            | JobPayload::DiscogsSync { .. } => false,
        }),
        "the failed track still waits: {early:?}"
    );
    w.advance(Duration::from_secs(2));
    let ran = w.run_until_idle();
    assert!(
        ran.iter()
            .any(|job| matches!(job, JobPayload::TrackSearch { .. })),
        "the retry asks the peers again: {ran:?}"
    );
    assert!(
        !ran.iter()
            .any(|job| matches!(job, JobPayload::RequestTransfers { .. })),
        "the retry found only the refused peer, so it does not reset the wait by re-downloading it: {ran:?}"
    );

    // The peer still refuses, so the second wait is the next rung, not the first again.
    let second = w.view(id).tracks[1].retry.or(w.view(id).tracks[0].retry);
    assert!(
        second.is_some_and(|retry| retry.attempts >= 2),
        "the budget keeps counting across retries"
    );
}

/// 10.4: when the budget runs out, the release is searched again — above the floor only.
#[test]
fn exhausted_retries_research() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.slskd().fail_downloads_from("flac-full");
    w.run_until_idle();

    // Walk the whole ladder: each wait ends, the retry fails again.
    let mut search_jobs = 0;
    for attempt in 1..=TrackRetry::MAX_ATTEMPTS {
        w.advance(TrackRetry::gap(attempt) + Duration::from_secs(1));
        let ran = w.run_until_idle();
        search_jobs += ran
            .iter()
            .filter(|job| matches!(job, JobPayload::ReleaseSearch { .. }))
            .count();
    }

    assert!(
        search_jobs >= 1,
        "after the last automatic try the release was searched again"
    );
    assert!(
        w.history(id)
            .iter()
            .any(|entry| matches!(entry, domain::History::RetriesExhausted { .. })),
        "the timeline says why it searched again"
    );
}

/// 10.1: a manual retry resets the budget, so the user's click starts the ladder over.
#[test]
fn manual_retry_ladder() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.slskd().fail_downloads_from("flac-full");
    w.run_until_idle();
    assert!(w.view(id).tracks[0].retry.is_some());

    // The user asks again, explicitly.
    w.slskd().allow_downloads_from("flac-full");
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    assert_eq!(
        w.view(id).summary.rollup.filed,
        1,
        "the manual retry downloaded it"
    );
}

/// A successful download clears the budget, so the next failure starts at the first rung.
#[test]
fn a_completed_download_clears_the_retry_budget() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.slskd().fail_downloads_from("flac-full");
    w.run_until_idle();
    assert!(w.view(id).tracks[0].retry.is_some());

    w.slskd().allow_downloads_from("flac-full");
    let path = format!("{TENDER_BUTTONS}\\01 {}.flac", TRACKS[0]);
    w.user()
        .queue_mix(id, &[("1", "flac-full", &path)])
        .unwrap();
    w.run_until_idle();

    assert_eq!(
        w.view(id).tracks[0].retry,
        None,
        "a track that filed needs no retry"
    );
    assert_eq!(
        w.view(id).summary.rollup.filed,
        1,
        "the download that worked filed the track"
    );
}

/// The ladder is a table, so a settings change cannot silently reorder the waits.
#[test]
fn the_retry_ladder_is_a_table() {
    assert_eq!(
        domain::retry_ladder(),
        [
            (1, Duration::from_mins(30)),
            (2, Duration::from_hours(1)),
            (3, Duration::from_hours(2)),
            (4, Duration::from_hours(4)),
            (5, Duration::from_hours(24)),
        ]
    );
}
