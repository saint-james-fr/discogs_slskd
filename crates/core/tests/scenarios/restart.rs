//! Story 5.4: work interrupted by a crash or a restart resumes, and the hunt's own state (its wait, its
//! attempts) survives with it.

use std::time::Duration;

use domain::{JobPayload, ReleaseStatus};
use dss_testkit::{FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Arc Of A Journey"];

fn tender_buttons() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1]), ("3", TRACKS[2])],
    )
}

/// A hunt interrupted before its search ran comes back and searches once, not twice.
#[test]
fn restart_mid_hunt_resumes() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    // The user hunts, and the app dies before the queued search runs.
    w.user().hunt(id).unwrap();
    let queued = w.job_count("queued");
    assert!(queued > 0, "the hunt queued its search");
    assert_eq!(
        w.view(id).summary.search,
        dss_core::release::SearchActivity::Queued,
        "waiting in the queue, not run yet"
    );

    // Launch again: the stored job, not a memory of the hunt, is what resumes it.
    let ran = w.launch();
    assert_eq!(
        ran.iter()
            .filter(|job| matches!(job, JobPayload::ReleaseSearch { .. }))
            .count(),
        1,
        "exactly one release search ran after the restart: {ran:?}"
    );
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the hunt finished what it queued before the crash"
    );
    assert_eq!(w.job_count("queued"), 0, "nothing left to re-run");
}

/// A track search interrupted mid-flight keeps the wait it earned, and does not restart the ladder.
#[test]
fn a_track_whose_search_was_interrupted_keeps_its_wait() {
    let mut w = World::new();
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    let waiting = w.view(id).tracks[2].hunt.expect("the gap track waits");
    assert_eq!(waiting.misses, 1);

    // Restart mid-wait: the wait is a stored instant, so it is neither lost nor restarted.
    w.launch();
    assert_eq!(w.view(id).tracks[2].hunt, Some(waiting));
    assert_eq!(w.run_until_idle(), [], "still waiting after the restart");

    // It fires at the instant it was always going to, with the second miss recorded.
    w.set_now(domain::Timestamp(waiting.next_try_at.0 + 1));
    let ran = w.run_until_idle();
    assert_eq!(
        ran,
        [JobPayload::TrackSearch {
            release: id,
            track: "3".into()
        }]
    );
    assert_eq!(w.view(id).tracks[2].hunt.map(|hunt| hunt.misses), Some(2));
}

/// A job whose runner went away mid-run is claimed again after its lease, and its attempts keep counting.
#[test]
fn an_abandoned_run_is_claimed_again_with_its_attempt_count() {
    let mut w = World::new();
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();

    let first = w.claim_one();
    assert_eq!(first.attempt, 1, "the first run");
    // The app dies here: nothing finishes the job, and its lease holds until it expires.

    w.advance(Duration::from_mins(6));
    let again = w.claim_one();
    assert_eq!(
        again.payload,
        JobPayload::ReleaseSearch { release: id },
        "the same work"
    );
    assert_eq!(again.attempt, 2, "on its second attempt");
}
