//! S6's first half: every change to a release appends its own line of history. Compaction is `timeline_compaction`'s
//! job; this is the record-keeping it compacts, and it is worth its own test because the timeline is only as good as
//! the writes: an input that changes the release and forgets to append would look correct on screen (the state is
//! right) while the history quietly lost the event.
//!
//! The shape of the guarantee: an input that leaves the aggregate unchanged writes no entry, and an input that changes
//! it writes at least one. That is the same pair the notice invariant checks, seen from the other side.

use domain::{History, ReleaseStatus, Scope};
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

#[test]
fn timeline_records_attempts() {
    let mut w = World::new();
    w.slskd()
        .add_peer(FakePeer::new("flac-full").sharing_album(TENDER_BUTTONS, &TRACKS, "flac"));
    let id = w.sync(&tender_buttons());

    // Listing it is the first line: the release arrived, from the collection.
    let after_sync = w.history(id);
    assert!(
        after_sync.iter().any(|entry| matches!(
            entry,
            History::Listed {
                scope: Scope::Collection
            }
        )),
        "a release's arrival is on its timeline: {after_sync:?}"
    );
    assert!(
        after_sync
            .iter()
            .any(|entry| matches!(entry, History::TracklistFetched { .. })),
        "so is the tracklist the sync fetched: {after_sync:?}"
    );

    // Hunting appends the start, and the search appends what it asked and what came back.
    w.user().hunt(id).unwrap();
    w.run_until_idle();
    let after_hunt = w.history(id);
    assert!(
        after_hunt.contains(&History::HuntStarted),
        "the hunt's start is recorded: {after_hunt:?}"
    );
    assert!(
        after_hunt
            .iter()
            .any(|entry| matches!(entry, History::Searched { .. })),
        "the search that ran is recorded, with the words and the count: {after_hunt:?}"
    );

    // Downloading appends the queueing, then filing appends the track.
    w.user().download_best(id).unwrap();
    w.run_until_idle();
    let after_download = w.history(id);
    assert!(
        after_download
            .iter()
            .any(|entry| matches!(entry, History::DownloadQueued { .. })),
        "the download that started is recorded: {after_download:?}"
    );
    let filed = after_download
        .iter()
        .filter(|entry| matches!(entry, History::TrackFiled { .. }))
        .count();
    assert_eq!(
        filed, 2,
        "each filed track gets its own line: {after_download:?}"
    );
    assert_eq!(
        w.view(id).summary.rollup.status(),
        ReleaseStatus::Complete,
        "the release finished, which is why the hunt ended"
    );

    // The whole point: the history is append-only and ordered, so the timeline reads as it happened.
    assert!(
        after_download.len() > after_hunt.len() && after_hunt.len() > after_sync.len(),
        "each step added lines rather than replacing them: {} → {} → {}",
        after_sync.len(),
        after_hunt.len(),
        after_download.len()
    );
}

#[test]
fn an_input_that_changes_nothing_writes_no_line() {
    let mut w = World::new();
    let id = w.sync(&tender_buttons());
    let before = w.history(id).len();

    // Stopping a hunt that was never started is a no-op, and the timeline says nothing happened.
    w.user().stop_hunt(id).unwrap();

    assert_eq!(
        w.history(id).len(),
        before,
        "an input that leaves the release alone appends nothing"
    );
}
