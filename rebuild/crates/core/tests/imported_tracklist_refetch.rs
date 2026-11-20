//! The end-to-end proof for the imported-tracklist fix, on one small release.
//!
//! The import derives a tracklist from file names and then claims it came from Discogs (the domain forbids tracks
//! without `tracklist_fetched`). `App::import_from` now queues `Fetches::All`, so the real titles arrive. This runs
//! the fetch through `App::handle` exactly as the fetch job does, and asserts what the user sees: the guessed title
//! is replaced, and the filed track keeps the path it already had on disk.

mod harness;

use dss_testkit::{DiscogsRelease, release_tracks};
use harness::{ImportHarness, LegacyDb, insert_legacy_release, insert_library_file};

/// The release page the fetch job asks Discogs for: same id, real titles.
fn fetched() -> DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - Tender Buttons",
        &[("1", "Paper Girl"), ("2", "Microscopic")],
    )
}

#[test]
fn a_fetch_replaces_the_guessed_title_and_keeps_the_file_on_disk() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/01 Unknown Track.flac",
    );

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    let guessed = h.tracks_of_first();
    assert_eq!(
        guessed[0].title, "Unknown Track",
        "guessed from the file name"
    );

    // The import queued the fetch; running it is what replaces the guess.
    assert_eq!(h.queued_fetches(), vec![1001]);
    h.fetch_tracklist(fetched().fetched);

    let real = h.tracks_of_first();
    assert_eq!(
        real[0].title, "Paper Girl",
        "Discogs title replaced the guess"
    );
    assert_eq!(real.len(), 2, "the second Discogs track was added");
    assert!(
        real[0].outcome.is_filed(),
        "the track already on disk is still filed, not re-downloaded"
    );
}
