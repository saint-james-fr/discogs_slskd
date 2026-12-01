//! S11: one automation window, per weekday, off by default. User clicks always run; nothing else starts outside
//! it, and the runner sleeps to the opening instead of polling.

use std::time::Duration;

use domain::schedule::Weekday;
use domain::{ReleaseStatus, Schedule};
use dss_testkit::{FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 2] = ["Paper Girl", "Microscopic"];
/// The same two tracks as Discogs lists them, so a peer sharing `TRACKS` really holds the release.
const POSITIONS: [(&str, &str); 2] = [("A1", "Paper Girl"), ("B1", "Microscopic")];

/// Scenarios start at 2026-01-01T00:00:00Z, a Thursday. A window from 01:00 to 08:00 is closed then.
fn closed_now() -> Schedule {
    Schedule::new(60, 8 * 60, [true; 7])
}

#[test]
fn a_closed_schedule_window_holds_back_everything_but_user_work() {
    let mut w = World::new();
    w.user().save_schedule(closed_now()).unwrap();
    let id = w.sync(&release_tracks(1, "Broadcast - Tender Buttons", &POSITIONS));

    // A background hunt (what the auto stages would ask for) waits for the window.
    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            ..Default::default()
        })
        .unwrap();
    w.auto_pass(&dss_core::auto_hunt::HealthyAuto);
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::Hunting,
        "the release was hunted: hunting is the user's standing intent"
    );

    // A release a job would search is held back; the user's own click is not.
    let other = w.sync(&release_tracks(2, "Broadcast - Haha Sound", &POSITIONS));
    w.user().hunt(other).unwrap();
    w.run_until_idle();
    assert_eq!(
        w.view(other).summary.rollup.status(),
        ReleaseStatus::Hunting,
        "user work ran outside the window"
    );
}

/// The window opens at 01:00, and the queued non-user search runs then, not before.
#[test]
fn schedule_window_respected() {
    let mut w = World::new();
    w.user().save_schedule(closed_now()).unwrap();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release_tracks(1, "Broadcast - Tender Buttons", &POSITIONS));

    // Automatic hunts (auto stage) are non-user work, and wait outside the window.
    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            ..Default::default()
        })
        .unwrap();
    let pass = w.auto_pass(&dss_core::auto_hunt::HealthyAuto);
    assert_eq!(
        pass.started, 1,
        "the hunt itself is recorded; its search waits for a slot"
    );
    assert_eq!(
        w.view(id).summary.search,
        dss_core::release::SearchActivity::Queued,
        "the search waits for the window rather than being dropped"
    );

    // Before the opening the queue stays idle; at 01:00 it runs.
    w.advance(Duration::from_mins(59));
    assert_eq!(w.run_until_idle(), [], "still closed");
    assert_eq!(
        w.view(id).summary.search,
        dss_core::release::SearchActivity::Queued
    );

    w.advance(Duration::from_mins(1));
    w.run_until_idle();
    assert_eq!(
        w.view(id).summary.search,
        dss_core::release::SearchActivity::Idle,
        "the search ran once the window opened"
    );
}

#[test]
fn no_schedule_means_automation_always_runs() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release_tracks(1, "Broadcast - Tender Buttons", &POSITIONS));

    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            ..Default::default()
        })
        .unwrap();
    w.auto_pass(&dss_core::auto_hunt::HealthyAuto);

    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "with no window configured, the search ran at once"
    );
}

#[test]
fn a_window_with_no_weekday_never_opens() {
    let mut w = World::new();
    let never = Schedule::whole_day([false; 7]);
    w.user().save_schedule(never).unwrap();
    w.slskd()
        .add_peer(FakePeer::new("p").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&release_tracks(1, "Broadcast - Tender Buttons", &POSITIONS));

    w.user()
        .save_preferences(dss_core::settings::Preferences {
            auto_search: true,
            ..Default::default()
        })
        .unwrap();
    w.auto_pass(&dss_core::auto_hunt::HealthyAuto);

    // A week of time changes nothing: automation stays held.
    w.advance(Duration::from_hours(24 * 7));
    assert_eq!(w.run_until_idle(), []);
    assert_eq!(
        w.view(id).summary.search,
        dss_core::release::SearchActivity::Queued,
        "nothing ever opens, so the search never runs"
    );
}

#[test]
fn the_saved_window_reads_back() {
    let mut w = World::new();
    let weeknights = Schedule::new(
        23 * 60,
        7 * 60,
        [true, true, true, true, true, false, false],
    );
    w.user().save_schedule(weeknights).unwrap();

    assert_eq!(
        w.saved_schedule(),
        weeknights,
        "minutes and weekdays round-trip through the settings row"
    );
    assert!(Weekday::from_name("mon").is_some());
}
