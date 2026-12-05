//! The Needs you snapshot: one scan serves the badge and the page for a moment instead of recomputing a
//! library-sized answer on every release notice.
#![expect(clippy::unwrap_used, reason = "test fixture")]
#![expect(
    clippy::disallowed_methods,
    reason = "the snapshot refresh runs on a spawned task; these tests poll it with a bounded real-time wait"
)]

use std::sync::Arc;
use std::time::Duration;

use domain::QualityTier;
use domain::ReleaseId;
use dss_core::release::NeedsYouSnapshot;
use dss_core::settings::Preferences;
use dss_testkit::{FakePeer, World, release_tracks};

const TENDER_BUTTONS: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Arc Of A Journey"];

fn below_floor_world() -> (World, ReleaseId) {
    let mut w = World::new();
    w.user()
        .save_preferences(Preferences {
            quality_floor: Some(QualityTier::Flac),
            ..Preferences::default()
        })
        .unwrap();
    w.slskd()
        .add_peer(FakePeer::new("mp3-full").sharing_album(TENDER_BUTTONS, &TRACKS, "mp3"));
    let release = release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", TRACKS[0]), ("2", TRACKS[1]), ("3", TRACKS[2])],
    );
    let id = w.sync(&release);
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    (w, id)
}

fn runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
}

#[test]
fn a_fresh_snapshot_is_served_without_scanning_again() {
    let (w, id) = below_floor_world();
    let rt = runtime();
    let first: Arc<NeedsYouSnapshot> = rt.block_on(w.app().needs_you()).unwrap();
    assert_eq!(
        first.badge, 3,
        "three below-floor tracks ask for a decision"
    );
    assert_eq!(first.entries.len(), 1);
    assert_eq!(first.entries[0].release, id);

    let second = rt.block_on(w.app().needs_you()).unwrap();
    assert!(
        Arc::ptr_eq(&first, &second),
        "the second read inside the window reuses the scan"
    );
}

#[test]
fn a_stale_snapshot_serves_while_one_background_scan_replaces_it() {
    let (mut w, _id) = below_floor_world();
    let rt = runtime();
    let first = rt.block_on(w.app().needs_you()).unwrap();
    assert_eq!(first.badge, 3);

    w.advance(Duration::from_secs(3));
    let stale = rt.block_on(w.app().needs_you()).unwrap();
    assert!(
        Arc::ptr_eq(&first, &stale),
        "an expired snapshot is served while the refresh runs"
    );

    // Let the spawned scan run; it reads through the store's writer and swaps the snapshot in. The sleep is real
    // time on purpose: on a loaded CI runner 200 async yields can finish before the writer thread has answered.
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(10));
        rt.block_on(tokio::task::yield_now());
        let next = rt.block_on(w.app().needs_you()).unwrap();
        if !Arc::ptr_eq(&first, &next) {
            assert_eq!(next.badge, 3);
            return;
        }
    }
    panic!("the background scan never replaced the stale snapshot");
}

#[test]
fn a_release_added_after_the_snapshot_joins_the_next_refresh() {
    let (mut w, _id) = below_floor_world();
    let rt = runtime();
    let first = rt.block_on(w.app().needs_you()).unwrap();
    assert_eq!(first.entries.len(), 1);

    // A second album, under the same floor: the commit after the snapshot is what marks it for the refresh.
    w.slskd()
        .add_peer(FakePeer::new("mp3-second").sharing_album(
            "Music\\Broadcast\\Ha Ha Sound",
            &["Colour Me In"],
            "mp3",
        ));
    let release = release_tracks(1002, "Broadcast - Ha Ha Sound", &[("1", "Colour Me In")]);
    let id = w.sync(&release);
    w.user().hunt(id).unwrap();
    w.run_until_idle();

    w.advance(Duration::from_secs(3));
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(10));
        rt.block_on(tokio::task::yield_now());
        let next = rt.block_on(w.app().needs_you()).unwrap();
        if next.entries.len() == 2 {
            assert_eq!(next.badge, 4, "three tracks before, one now");
            assert!(next.entries.iter().any(|entry| entry.release == id));
            return;
        }
    }
    panic!("the background refresh never merged the new release");
}

#[test]
fn a_new_quality_floor_re_ranks_every_release() {
    let (mut w, _id) = below_floor_world();
    let rt = runtime();
    let first = rt.block_on(w.app().needs_you()).unwrap();
    assert_eq!(first.badge, 3, "the mp3 copy is under the floor");

    // Dropping the floor makes every release's sources rank differently, so no cached entry can be reused.
    w.user().save_preferences(Preferences::default()).unwrap();
    w.advance(Duration::from_secs(3));
    for _ in 0..100 {
        std::thread::sleep(Duration::from_millis(10));
        rt.block_on(tokio::task::yield_now());
        let next = rt.block_on(w.app().needs_you()).unwrap();
        if next.badge == 0 {
            assert!(next.entries.is_empty(), "nothing is under a floor any more");
            return;
        }
    }
    panic!("the full rescan after a ranking change never ran");
}
