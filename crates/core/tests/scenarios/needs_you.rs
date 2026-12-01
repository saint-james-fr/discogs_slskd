//! Needs you (stories 11.1, 11.2, 12.2): what asks for a person while the app keeps working on the rest.

use domain::{Lane, QualityTier};
use dss_core::release::NeedsYouCounts;
use dss_core::settings::Preferences;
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

/// 12.2: only below-floor copies exist for a track, so the track asks for a decision while the hunt for a
/// better copy goes on in the background.
#[test]
fn below_floor_needs_you_while_hunting() {
    let mut w = World::new();
    w.user()
        .save_preferences(Preferences {
            quality_floor: Some(QualityTier::Flac),
            ..Preferences::default()
        })
        .unwrap();
    // Every track, in mp3 only.
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // Three tracks, each only below the floor: three decisions, and the release still hunts.
    let entries = w.needs_you();
    assert_eq!(entries.len(), 1);
    assert_eq!(entries[0].release, id);
    let lanes: Vec<Lane> = entries[0].lanes.iter().map(|entry| entry.lane).collect();
    assert_eq!(
        lanes,
        [
            Lane::UnderYourFloor,
            Lane::UnderYourFloor,
            Lane::UnderYourFloor
        ],
        "one entry per track that only has a below-floor copy"
    );

    let counts = w.needs_you_counts();
    assert_eq!(counts.under_your_floor, 3);
    assert_eq!(counts.badge, 3, "each asks for a decision");
    assert_eq!(counts.not_found_yet, 0);
    assert_eq!(counts.cant_file, 0);

    assert!(
        entries[0].lanes.iter().all(|entry| entry.track.is_some()),
        "the lane names the track to decide about"
    );
}

/// Taking a below-floor copy by hand files it and clears its lane; a good copy asks for nothing.
#[test]
fn taking_a_below_floor_copy_clears_the_lane() {
    let mut w = World::new();
    w.user()
        .save_preferences(Preferences {
            quality_floor: Some(QualityTier::Flac),
            ..Preferences::default()
        })
        .unwrap();
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    assert_eq!(w.needs_you_counts().under_your_floor, 3);

    // The user picks the mp3 for one track anyway.
    let path = format!("{TENDER_BUTTONS}\\01 {}.mp3", TRACKS[0]);
    w.user().queue_mix(id, &[("1", "mp3-full", &path)]).unwrap();
    w.run_until_idle();

    assert_eq!(
        w.needs_you_counts().under_your_floor,
        2,
        "the filed track no longer asks"
    );
    assert_eq!(w.view(id).summary.rollup.filed, 1);
}

/// A release with a good copy to take asks for nothing: a candidate is a download, not a decision.
#[test]
fn a_copy_above_the_floor_is_not_a_decision() {
    let mut w = World::new();
    w.user()
        .save_preferences(Preferences {
            quality_floor: Some(QualityTier::Flac),
            ..Preferences::default()
        })
        .unwrap();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    assert!(w.needs_you().is_empty());
    assert_eq!(
        w.needs_you_counts(),
        NeedsYouCounts::default(),
        "nothing to decide"
    );
}

/// The badge counts decisions, not information: a track searched several times shows in its lane but does not
/// ring the badge.
#[test]
fn a_track_not_found_yet_does_not_ring_the_badge() {
    let mut w = World::new();
    // Nobody shares it.
    let id = w.sync(&tender_buttons());

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // Walk the wait ladder past the rounds that count as "looked properly".
    for miss in 1..=domain::TrackHunt::ROUNDS_BEFORE_NEEDS_YOU {
        w.advance(domain::TrackHunt::gap(miss));
        w.run_until_idle();
    }

    let entries = w.needs_you();
    assert!(
        entries[0]
            .lanes
            .iter()
            .any(|entry| entry.lane == Lane::NotFoundYet),
        "the track is listed once it has been searched enough times"
    );
    assert_eq!(w.needs_you_counts().badge, 0, "information, not a decision");
}
