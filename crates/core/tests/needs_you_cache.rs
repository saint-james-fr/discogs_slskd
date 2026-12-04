//! The Needs you snapshot: one scan serves the badge and the page for a moment instead of recomputing a
//! library-sized answer on every release notice.
#![expect(clippy::unwrap_used, reason = "test fixture")]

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

    // Let the spawned scan run; it reads through the store's writer and swaps the snapshot in.
    for _ in 0..200 {
        rt.block_on(tokio::task::yield_now());
        let next = rt.block_on(w.app().needs_you()).unwrap();
        if !Arc::ptr_eq(&first, &next) {
            assert_eq!(next.badge, 3);
            return;
        }
    }
    panic!("the background scan never replaced the stale snapshot");
}
