//! Traceability `gap-incomplete-policy`: today's app had a per-album policy with an opt-in, a dismissal and a
//! "started as a partial mix" marker. P8 replaces all of it with one rule that needs no per-album state: a gap is a
//! wanted track that is not filed, and it is hunted for as long as the release is hunted.

use domain::{ReleaseStatus, TrackHunt};
use dss_core::release::NeedsYouCounts;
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

#[test]
fn a_partial_album_needs_no_opt_in_to_be_hunted() {
    let mut w = World::new();
    // A peer shares two of the three tracks: the album arrives short.
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1", "2"]).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 2, "the two shared tracks filed");
    assert_eq!(
        view.summary.rollup.wanted_missing, 1,
        "the short album's gap is one wanted track"
    );

    // No opt-in, no dismissal, no "partial mix" marker: the gap track is simply in its loop.
    let gap = &view.tracks[2];
    assert!(
        gap.hunt.is_some(),
        "the gap track hunts without the user opting in"
    );
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the release is still being worked on"
    );
}

#[test]
fn unticking_the_gap_replaces_dismissing_the_album() {
    let mut w = World::new();
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1", "2"]).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound
    );

    // "I don't want the third track" used to mean dismissing the album from an incomplete lane.
    w.user().untick(id, "3").unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::Complete,
        "the album is complete once nothing wanted is missing"
    );
    assert_eq!(view.tracks[2].hunt, None, "an unticked track stops hunting");
    assert!(
        w.needs_you().is_empty(),
        "nothing asks for a person: there is no incomplete-album lane to sit in"
    );
}

/// The one policy is visible in Needs you as a decision only when the gap has a below-floor copy; a short album
/// nobody has a copy of is not an inbox item, it is just still hunting.
#[test]
fn a_short_album_is_not_an_inbox_item_by_itself() {
    let mut w = World::new();
    w.user()
        .save_preferences(dss_core::settings::Preferences {
            quality_floor: Some(domain::QualityTier::Flac),
            ..Default::default()
        })
        .unwrap();
    // Two FLAC tracks and a third only as mp3: one gap, under the floor.
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
    w.slskd().add_peer(
        FakePeer::new("lossy").sharing(&format!("{TENDER_BUTTONS}\\03 {}.mp3", TRACKS[2])),
    );
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let counts: NeedsYouCounts = w.needs_you_counts();
    assert_eq!(
        counts.under_your_floor, 1,
        "the one gap with only a lossy copy asks for a decision"
    );
    assert_eq!(counts.not_found_yet, 0);
}

/// The loop keeps going on its own: no lane, no opt-in, and the gap track keeps its ladder after a search finds
/// nothing.
#[test]
fn a_gap_that_nobody_has_keeps_its_own_loop() {
    let mut w = World::new();
    w.slskd().add_peer(FakePeer::new("partial").sharing_album(
        TENDER_BUTTONS,
        &TRACKS[..2],
        "flac",
    ));
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let hunt = w.view(id).tracks[2].hunt.expect("the gap track waits");
    assert_eq!(hunt.misses, 1);
    assert_eq!(
        hunt.next_try_at,
        w.now().plus(TrackHunt::gap(1)),
        "the first wait, with no album-level setting to consult"
    );
}
