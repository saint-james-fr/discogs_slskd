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
fn downloading_a_folder_makes_an_other_release_already_transferring() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.download_suggestion(&found.suggestions[0], None);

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
        ReleaseStatus::Transferring,
        "the picked folder is already a source, so the download starts with the pick"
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
    let id = w.download_suggestion(&found.suggestions[0], None);

    // No hunt and no second click: the folder the user picked is already downloading.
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
fn a_picked_folder_whose_files_repeat_the_artist_still_downloads() {
    // The folder is "Le Knight Club - Crydamoure- Waves I" and its one file repeats the artist, so the title
    // read off the file carries that prefix too. The verified match must not count it against the file.
    let mut w = World::new();
    w.slskd().add_peer(
        FakePeer::new("NullJackal").file(domain::search::SharedFile {
            path: "Vaporwave\\Le Knight Club\\Le Knight Club - Crydamoure- Waves I\\Le Knight Club - Crydamoure- Waves I - 17 Santa Claus.wav".into(),
            size: 38_899_772,
            extension: "wav".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(220),
            locked: false,
        }),
    );

    let found = w.lookup("le knight club santa claus", LookupMode::Release);
    let id = w.download_suggestion(&found.suggestions[0], None);

    let view = w.view(id);
    assert_eq!(
        view.tracks.len(),
        1,
        "the folder's one file is the tracklist"
    );
    assert_eq!(
        view.summary.rollup.status(),
        ReleaseStatus::Transferring,
        "the pick queued its transfer instead of refusing it"
    );
}

#[test]
fn a_pick_needs_no_discogs_at_all() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // Discogs is not connected: P6 says the link is optional and comes afterwards.
    w.user().disconnect_discogs().unwrap();

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let id = w.download_suggestion(&found.suggestions[0], None);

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
    let id = w.download_suggestion(&found.suggestions[0], None);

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

/// How many Soulseek searches the fake has started. A lookup starts one, deletes it, and leaves nothing.
fn searches_started(w: &World) -> usize {
    w.slskd()
        .requests()
        .iter()
        .filter(|request| request.starts_with("start "))
        .count()
}

/// How many times the app has asked slskd for a search's state.
fn search_polls(w: &World) -> usize {
    w.slskd()
        .requests()
        .iter()
        .filter(|request| request.starts_with("poll "))
        .count()
}

#[test]
fn downloading_a_result_takes_the_folder_the_page_showed_without_searching_again() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let starts = searches_started(&w);

    let id = w.download_suggestion(&found.suggestions[0], None);

    assert_eq!(
        searches_started(&w),
        starts,
        "the ranked answer is already stored; replaying the search would rank a different list"
    );
    let view = w.view(id);
    assert_eq!(view.summary.scope, Scope::Other);
    assert_eq!(view.summary.artist, "Broadcast");
    assert_eq!(view.summary.title, "Tender Buttons");
    assert_eq!(view.tracks.len(), 3, "one track per file of the folder");
    assert_eq!(
        view.candidates
            .first()
            .map(|candidate| candidate.peer.0.clone()),
        Some("flac-full".to_owned()),
        "the picked folder is the release's source"
    );
}

#[test]
fn taking_one_track_from_a_folder_downloads_only_that_track() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    let found = w.lookup("broadcast tender buttons", LookupMode::Release);

    let id = w.download_suggestion(
        &found.suggestions[0],
        Some(vec![domain::Position("2".to_owned())]),
    );
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(
        view.summary.rollup.filed, 1,
        "a per-track download takes one file, not the album"
    );
    let filed: Vec<&str> = view
        .tracks
        .iter()
        .filter(|track| track.outcome.is_filed())
        .map(|track| track.position.0.as_str())
        .collect();
    assert_eq!(filed, ["2"]);
    assert_eq!(
        view.tracks.len(),
        3,
        "the folder's other tracks stay listed"
    );
}

#[test]
fn a_folder_with_a_repeated_position_downloads_numbered_by_file_order() {
    let mut w = World::new();
    // Two files claim track 1. Refusing the folder ("tracklist has position 1 twice") left the user with no way to
    // take it, so the folder is numbered by file order and the page warns instead.
    w.slskd().add_peer(
        FakePeer::new("dup")
            .sharing("Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac")
            .sharing("Music\\Broadcast\\Tender Buttons\\01 Microscopic.flac"),
    );
    let found = w.lookup("broadcast tender buttons", LookupMode::Release);

    let id = w.download_suggestion(&found.suggestions[0], None);
    w.run_until_idle();

    let view = w.view(id);
    let positions: Vec<&str> = view.tracks.iter().map(|t| t.position.0.as_str()).collect();
    assert_eq!(positions, ["1", "2"]);
    assert_eq!(view.tracks[1].title, "Microscopic");
    assert_eq!(view.summary.rollup.filed, 2);
    assert_eq!(
        w.list().len(),
        1,
        "one release, not an empty one left behind"
    );
}

#[test]
fn a_linked_folder_with_the_wrong_lengths_downloads_once_the_user_says_anyway() {
    let mut w = World::new();
    // The files run 150 s, the catalog says 210 s: the strict download cannot trust any of them.
    w.slskd()
        .add_peer(FakePeer::new("short").sharing_album_with_length(FOLDER, &TRACKS, "flac", 150));
    let discogs = release_tracks(
        3002,
        "Broadcast - Tender Buttons",
        &[
            ("1", "Paper Girl"),
            ("2", "Microscopic"),
            ("3", "Black Cat"),
        ],
    );
    w.discogs().add(&discogs);
    let link = domain::lookup::CatalogLink::release(discogs.fetched);
    let found = w.lookup_linked("broadcast tender buttons", LookupMode::Release, Some(&link));

    let failure = w.download_suggestion_error(&found.suggestions[0], None);
    assert!(
        failure.contains("not a confident match") && failure.contains("length"),
        "the refusal names the length: {failure}"
    );

    let id = w.download_suggestion_unverified(&found.suggestions[0]);
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 3, "every track was taken");
    assert_eq!(
        w.list().len(),
        1,
        "the retry reused the release the refusal made"
    );
}

#[test]
fn a_disc_and_track_folder_downloads_instead_of_repeating_position_one() {
    let mut w = World::new();
    // The Clair Obscur shape: every file starts "1-NN", so the disc number used to be every file's position.
    w.slskd().add_peer(
        FakePeer::new("discs")
            .sharing("Music\\Lorien Testard\\Clair Obscur OST\\1-01 Lumiere.flac")
            .sharing("Music\\Lorien Testard\\Clair Obscur OST\\1-02 Maelle.flac")
            .sharing("Music\\Lorien Testard\\Clair Obscur OST\\1-03 Sciel.flac"),
    );
    let found = w.lookup("clair obscur", LookupMode::Release);

    let id = w.download_suggestion(&found.suggestions[0], None);
    w.run_until_idle();

    let view = w.view(id);
    let positions: Vec<&str> = view.tracks.iter().map(|t| t.position.0.as_str()).collect();
    assert_eq!(positions, ["1-1", "1-2", "1-3"]);
    assert_eq!(
        view.tracks[0].title, "Lumiere",
        "the number leaves the title"
    );
    assert_eq!(view.summary.rollup.filed, 3);
}

#[test]
fn downloading_a_linked_release_files_the_track_that_was_asked_for() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    let discogs = release_tracks(
        3001,
        "Broadcast - Tender Buttons",
        &[
            ("1", "Paper Girl"),
            ("2", "Microscopic"),
            ("3", "Black Cat"),
        ],
    );
    w.discogs().add(&discogs);
    let link = domain::lookup::CatalogLink::release(discogs.fetched);

    let found = w.lookup_linked("broadcast tender buttons", LookupMode::Release, Some(&link));

    assert_eq!(
        found.suggestions[0].covered,
        Some(3),
        "the linked tracklist says the folder is complete"
    );
    assert_eq!(found.suggestions[0].coverage, Some(vec![true, true, true]));
    let id = w.download_suggestion(
        &found.suggestions[0],
        Some(vec![domain::Position("2".to_owned())]),
    );
    w.run_until_idle();

    let view = w.view(id);
    assert_eq!(view.summary.scope, Scope::Other, "still a manual pick");
    assert_eq!(
        view.discogs,
        Some(domain::DiscogsId(3001)),
        "the pick carries the catalog it was linked to"
    );
    assert_eq!(view.summary.title, "Tender Buttons");
    assert_eq!(
        view.tracks.len(),
        3,
        "the catalog's tracklist, not the file names"
    );
    assert_eq!(view.tracks[1].title, "Microscopic");
    assert_eq!(view.summary.rollup.filed, 1);
}

#[test]
fn a_lookup_fills_in_while_the_search_is_still_open() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // Three polls, and answers readable while it runs: the page paints before the search settles.
    w.slskd().set_polls_to_finish(3);
    w.slskd().expose_responses_while_running();

    let (found, partials) =
        w.lookup_with_partial("broadcast tender buttons", LookupMode::Release, None);

    assert!(
        partials.len() >= 2,
        "the page paints the search before it settles: {} reports",
        partials.len()
    );
    assert!(
        partials
            .iter()
            .all(|(partial, tally)| partial.suggestions.len() == 1 && tally.peers == 1),
        "every poll shows the answers that have arrived"
    );
    assert_eq!(found.suggestions.len(), 1);
}

#[test]
fn a_query_the_network_ignores_is_retried_with_a_wildcard_first() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // Soulseek answers nothing to the phrase; the documented workaround wildcards the artist's first letter.
    w.slskd().silence_query("broadcast");
    let ladder = [
        "*roadcast Tender Buttons".to_owned(),
        "Tender Buttons".to_owned(),
    ];

    let found = w.lookup_retry("broadcast tender buttons", LookupMode::Release, &ladder);

    assert_eq!(
        found.query, "*roadcast Tender Buttons",
        "the wildcard variant was tried first, and answered"
    );
    assert_eq!(found.suggestions.len(), 1);
    assert_eq!(found.peers, 1);
}

#[test]
fn a_blocked_phrase_falls_back_to_dropping_its_first_word() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // Both the phrase and its wildcarded form are ignored; dropping the blocked word answers.
    w.slskd().silence_query("broadcast");
    w.slskd().silence_query("roadcast");
    let ladder = [
        "*roadcast Tender Buttons".to_owned(),
        "Tender Buttons".to_owned(),
    ];

    let found = w.lookup_retry("broadcast tender buttons", LookupMode::Release, &ladder);

    assert_eq!(found.query, "Tender Buttons");
    assert_eq!(found.suggestions.len(), 1);
}

#[test]
fn a_lookup_waits_out_the_gap_between_complete_and_its_answers() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // slskd marks the search complete, then writes the responses a moment later. The lookup must not read the gap
    // as "nothing found".
    w.slskd().lag_responses_after_completion(1);

    let found = w.lookup("broadcast tender buttons", LookupMode::Release);

    assert_eq!(
        found.suggestions.len(),
        1,
        "the answer written after the complete flag is still the answer"
    );
}

#[test]
fn a_quiet_search_stops_before_the_whole_window() {
    let mut w = World::new();
    sharing(&mut w, "flac-full", "flac");
    // A window that would stay open for 30 polls; the answer count goes quiet after the first.
    w.slskd().set_polls_to_finish(30);

    let polls_before = search_polls(&w);
    let found = w.lookup("broadcast tender buttons", LookupMode::Release);
    let polls = search_polls(&w) - polls_before;

    assert_eq!(found.suggestions.len(), 1);
    assert!(
        polls < 15,
        "a quiet search is stopped early instead of idling for the 30-poll window: {polls} polls"
    );
    assert!(
        w.slskd()
            .requests()
            .iter()
            .any(|request| request.starts_with("stop ")),
        "the search was stopped, and its answers read after it settled"
    );
}
