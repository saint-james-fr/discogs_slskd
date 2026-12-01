//! M6-U5: the live Diagnostics read model. Two things are worth proving about it, and they are different:
//!
//! - the **counters** agree with the queue and the peer tables they summarise, so the header line cannot drift from what
//!   the rest of the app is doing;
//! - the **feed** filters by area and level over real history, because a filter that quietly returns everything is worse
//!   than no filter at all.

use dss_core::diagnostics::{Activity, Area, Level};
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

fn sharing(w: &mut World) {
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(FOLDER, &TRACKS, "flac"));
}

#[test]
fn activity_is_recorded_and_filtered() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_best(id).unwrap();
    w.run_until_idle();

    // Unfiltered: everything that happened, newest first.
    let all = w.entries(&[], None);
    assert!(!all.is_empty(), "there is history to read");
    let times: Vec<i64> = all.iter().map(|entry| entry.at.0).collect();
    assert!(
        times.windows(2).all(|pair| pair[0] >= pair[1]),
        "newest first: {times:?}"
    );

    // Filing is a library entry, so the next filter has something to exclude.
    assert!(
        all.iter().any(|entry| entry.area == Area::Library),
        "filing is a library line: {all:?}"
    );

    // Search only: no download or library line in it.
    let searches = w.entries(&[Area::Search], None);
    assert!(!searches.is_empty(), "a hunt is a search");
    assert!(
        searches.iter().all(|entry| entry.area == Area::Search),
        "the area filter is not advisory"
    );

    // Two areas at once, as the page's checkboxes allow.
    let both = w.entries(&[Area::Search, Area::Library], None);
    assert!(
        both.len() > searches.len(),
        "adding an area widens the feed rather than narrowing it"
    );
    assert!(
        both.iter()
            .all(|entry| matches!(entry.area, Area::Search | Area::Library))
    );

    // Warnings only: never an ordinary line.
    let warnings = w.entries(&[], Some(Level::Warn));
    assert!(
        warnings.iter().all(|entry| entry.level >= Level::Warn),
        "no info line slipped through a warn filter: {warnings:?}"
    );
}

#[test]
fn the_counters_agree_with_the_queue() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());

    // Before anything: nothing running.
    let quiet = w.activity();
    assert_eq!(quiet.searching, 0);
    assert_eq!(quiet.waiting, 0);
    assert_eq!(quiet.downloading, 0);
    assert_eq!(quiet.queued_at_peer, 0);

    w.user().hunt(id).unwrap();
    w.run_until_idle();

    let after = w.activity();
    assert_eq!(after.searching, 0, "the hunt finished");
    assert_eq!(after.waiting, 0, "and nothing is left queued");
    // The queue itself agrees, which is the point of counting from it.
    assert_eq!(after.searching, w.search_jobs("running"));
    assert_eq!(after.waiting, w.search_jobs("queued"));
}

#[test]
fn a_running_search_is_named_in_its_slot() {
    let mut w = World::new();
    sharing(&mut w);
    // A search that stays running, so there is a slot to name.
    w.slskd().hold_searches();
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    // Claim the job without letting it finish, as a runner mid-search would leave it.
    w.claim_one();

    let slots = w.search_slots();

    assert_eq!(slots.len(), 1, "one search is running: {slots:?}");
    assert_eq!(slots[0].artist, "Broadcast");
    assert_eq!(slots[0].title, "Tender Buttons");
    assert_eq!(slots[0].release, id);
}

#[test]
fn the_feed_and_counters_are_empty_on_a_fresh_store() {
    let w = World::new();

    assert!(
        w.entries(&[], None).is_empty(),
        "nothing has happened yet, and the page says so rather than inventing a line"
    );
    assert_eq!(w.activity(), Activity::default());
    assert!(w.search_slots().is_empty());
}

#[test]
fn a_transfer_that_stops_is_a_warning_in_the_feed() {
    let mut w = World::new();
    sharing(&mut w);
    let id = w.sync(&tender_buttons());
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    // A stall is a stopped transfer and a failover: both are worth the warning.
    w.slskd().fail_downloads_from("flac-full");
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    let feed = w.entries(&[Area::Download], None);
    assert!(
        feed.iter().any(|entry| entry.level >= Level::Warn),
        "the failure is in the feed as a warning: {feed:?}"
    );
}

#[test]
fn a_peer_being_skipped_is_counted() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("offline-peer").sharing_album(FOLDER, &TRACKS, "flac"));
    w.slskd().offline_downloads_from("offline-peer");
    let id = w.sync(&tender_buttons());

    assert_eq!(w.activity().peers_skipped, 0, "nothing skipped yet");

    w.user().hunt(id).unwrap();
    w.run_until_idle();
    w.user().download_tracks(id, &["1"]).unwrap();
    w.run_until_idle();

    assert_eq!(
        w.activity().peers_skipped,
        1,
        "the peer that went offline is being skipped"
    );
}
