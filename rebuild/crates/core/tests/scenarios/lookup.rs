//! P6's manual search, done as the brainstorm decided it: the typed words go to **Soulseek**, the ranked answers
//! come back before any release exists, and picking one makes an "Other" release from the folder's own file names.
//!
//! The distinction that matters here is invisible in the UI but is the whole point of the design: Discogs is *not*
//! consulted to find anything. These tests run with Discogs holding only the collection, so a search that quietly
//! fell back to a Discogs lookup would find nothing at all.

use domain::lookup::{LookupMode, tracklist_of};
use domain::{History, ReleaseStatus, Scope};
use dss_testkit::{FakePeer, World, release_tracks};

const FOLDER: &str = "Music\\Broadcast\\Tender Buttons";
const TRACKS: [&str; 3] = ["Paper Girl", "Microscopic", "Black Cat"];

/// A peer sharing the album, with three files named the way people name them.
fn sharing(w: &mut World, peer: &str, extension: &str) {
    w.slskd()
        .add_peer(FakePeer::new(peer).sharing_album(FOLDER, &TRACKS, extension));
}

/// The collection, which has nothing to do with what is searched for.
fn collection() -> dss_testkit::DiscogsRelease {
    release_tracks(
        1001,
        "Broadcast - The Noise Made by People",
        &[("1", "Long Was the Year")],
    )
}

#[test]
fn manual_search_asks_soulseek_not_discogs() {
    let mut w = World::new();
    w.sync(&collection());
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);

    assert_eq!(
        found.suggestions.len(),
        1,
        "the folder Soulseek answered with: {:?}",
        found.suggestions
    );
    assert_eq!(found.query, "broadcast tender buttons");
    let suggestion = &found.suggestions[0];
    assert_eq!(suggestion.peer.0, "flac-full");
    assert_eq!(suggestion.name, "Tender Buttons");
    assert_eq!(suggestion.files.len(), 3, "every file the folder holds");
    assert_eq!(suggestion.rank, 1);

    // The words reached Soulseek, and a release exists for none of it yet.
    assert!(
        w.slskd().searches().is_empty(),
        "the finished lookup is deleted from slskd, leaving nothing behind"
    );
    assert_eq!(
        w.list().len(),
        1,
        "only the collection release is listed: a lookup creates nothing"
    );
}

#[test]
fn the_words_decide_what_is_offered() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("completely different words", LookupMode::Release);

    assert!(
        found.suggestions.is_empty(),
        "a folder those words do not name is not offered: {:?}",
        found.suggestions
    );
}

#[test]
fn track_mode_finds_a_song_inside_an_album() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("broadcast microscopic", LookupMode::Track);

    assert_eq!(found.suggestions.len(), 1, "{:?}", found.suggestions);
    let suggestion = &found.suggestions[0];
    assert_eq!(
        suggestion.files.len(),
        1,
        "a track suggestion is one file, not the folder"
    );
    assert!(
        suggestion.name.contains("Microscopic"),
        "the file the words name: {}",
        suggestion.name
    );
}

#[test]
fn picking_a_folder_makes_an_other_release_ready_to_download() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.pick_suggestion(&found.suggestions[0]);

    let view = w.view(id);
    assert_eq!(
        view.summary.scope,
        Scope::Other,
        "a third scope, not the collection"
    );
    assert_eq!(view.summary.artist, "Broadcast", "read off the folder");
    assert_eq!(view.summary.title, "Tender Buttons");
    assert_eq!(view.tracks.len(), 3, "one track per file");
    assert!(
        view.tracks.iter().all(|track| track.wanted),
        "every track is wanted until the user unticks"
    );
    assert_eq!(
        view.tracks[0].title, "Paper Girl",
        "the file's own name is the track's title"
    );
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::CandidatesFound,
        "the picked folder is already a source, so downloading is one step"
    );
    let timeline = w.history(id);
    assert!(
        timeline.iter().any(|entry| matches!(
            entry,
            History::Listed {
                scope: Scope::Other
            }
        )),
        "the timeline says it is an Other release: {timeline:?}"
    );
    assert!(
        timeline.contains(&History::HuntStarted),
        "and that picking started pursuing it: {timeline:?}"
    );
}

#[test]
fn a_picked_folder_downloads_and_files_like_any_release() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.pick_suggestion(&found.suggestions[0]);

    // No hunt needed: the source the user picked is the one to take (P6's "same engine as collection hunts").
    w.user().download_best(id).unwrap();
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::Complete,
        "every track filed: the pick flows into the ordinary pipeline"
    );
    assert_eq!(view.summary.rollup.filed, 3);
}

#[test]
fn a_pick_needs_no_discogs_at_all() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // Discogs is not connected: P6 says the link is optional and comes afterwards.
    w.user().disconnect_discogs().unwrap();

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.pick_suggestion(&found.suggestions[0]);

    let view = w.view(id);
    assert_eq!(view.summary.scope, Scope::Other);
    assert_eq!(
        view.tracks.len(),
        3,
        "the tracklist came from the file names, not from a catalog"
    );
}

#[test]
fn a_folder_name_with_an_artist_in_it_gives_both() {
    let mut w = World::new();
    w.slskd().add_peer(FakePeer::new("flac-full").sharing_album(
        "Music\\Broadcast - Tender Buttons",
        &TRACKS,
        "flac",
    ));

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.pick_suggestion(&found.suggestions[0]);

    let view = w.view(id);
    assert_eq!(view.summary.artist, "Broadcast");
    assert_eq!(view.summary.title, "Tender Buttons");
}

#[test]
fn a_lookup_with_the_engine_down_says_so_rather_than_finding_nothing() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    w.engine_down();

    let failure = w.lookup_error("broadcast tender buttons", LookupMode::Release);

    assert!(
        failure.contains("Soulseek is not ready"),
        "a dead engine is a reason, not an empty result: {failure}"
    );
}

#[test]
fn the_tracklist_of_a_pick_keeps_the_files_in_the_order_the_peer_listed_them() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    let found = w.lookup("broadcast tender buttons", LookupMode::Release);

    let tracks = tracklist_of(&found.suggestions[0].files);

    assert_eq!(tracks.len(), 3);
    // The fake shares files as "01 <title>.flac", so the numbers and titles come from the names.
    assert_eq!(tracks[0].position, "1");
    assert_eq!(tracks[0].title, TRACKS[0]);
    assert_eq!(tracks[2].position, "3");
    assert_eq!(tracks[2].title, TRACKS[2]);
}
