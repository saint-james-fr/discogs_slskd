use super::*;
use crate::search::MP3_GOOD_KBPS;
use crate::search::SharedFile;

fn flac(path: &str, length: u32) -> SharedFile {
    SharedFile {
        path: path.into(),
        // Half of uncompressed PCM: safely above the 30 % floor a real lossless encode clears.
        size: u64::from(length) * 44_100 * 2 * 2 / 2,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(length),
        locked: false,
    }
}

fn answer(peer: &str, files: Vec<SharedFile>) -> PeerAnswer {
    PeerAnswer {
        peer: peer.into(),
        files,
        free_slot: true,
        upload_speed: 2_000,
        queue_length: 0,
    }
}

fn rules() -> RankRules {
    RankRules::default()
}

fn run(words: &str, mode: LookupMode, answers: &[PeerAnswer]) -> Lookup {
    lookup(words, mode, answers, rules(), MatchRules::default(), None)
}

#[test]
fn the_query_is_the_words_collapsed_and_trimmed() {
    assert_eq!(
        lookup_query("  Broadcast   Tender \t Buttons "),
        Some("Broadcast Tender Buttons".to_owned())
    );
    assert_eq!(lookup_query("   "), None);
    assert_eq!(lookup_query(""), None);
}

#[test]
fn an_empty_query_asks_nothing() {
    let found = run("  ", LookupMode::Release, &[]);
    assert!(found.suggestions.is_empty());
    assert_eq!(found.query, "");
}

#[test]
fn release_mode_offers_whole_folders_best_first() {
    let answers = [
        answer(
            "lossy",
            vec!["Music\\Broadcast\\Tender Buttons\\01 Paper Girl.mp3".into()]
                .into_iter()
                .map(|path| SharedFile {
                    path,
                    size: 9_000_000,
                    extension: "mp3".into(),
                    bit_rate: Some(MP3_GOOD_KBPS),
                    bit_depth: None,
                    sample_rate: Some(44_100),
                    length_secs: Some(220),
                    locked: false,
                })
                .collect(),
        ),
        answer(
            "flac",
            vec![
                flac("Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac", 220),
                flac("Music\\Broadcast\\Tender Buttons\\02 Microscopic.flac", 200),
            ],
        ),
    ];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    assert_eq!(found.suggestions.len(), 2);
    assert_eq!(
        found.suggestions[0].peer.0, "flac",
        "FLAC ranks above MP3 under the default tier order"
    );
    assert_eq!(found.suggestions[0].rank, 1);
    assert_eq!(found.suggestions[0].name, "Tender Buttons");
    assert_eq!(found.suggestions[0].files.len(), 2);
    assert_eq!(found.suggestions[1].rank, 2);
}

#[test]
fn track_mode_offers_single_files_even_from_an_album() {
    let answers = [answer(
        "peer",
        vec![
            flac("Music\\Broadcast\\Best Of\\07 Paper Girl.flac", 220),
            flac("Music\\Broadcast\\Best Of\\08 Microscopic.flac", 200),
        ],
    )];

    let found = run("broadcast paper girl", LookupMode::Track, &answers);

    // The point of track mode: the song is found inside a folder of something else, and only the file the words
    // name is offered — "Microscopic" is not an answer to a search for "paper girl".
    assert_eq!(found.suggestions.len(), 1, "{:?}", found.suggestions);
    assert_eq!(found.suggestions[0].name, "07 Paper Girl");
    assert_eq!(
        found.suggestions[0].files.len(),
        1,
        "a track suggestion holds exactly the file it names"
    );
    // The folder it came from is kept, so picking it can still say where the file lives.
    assert_eq!(found.suggestions[0].directory, "Music\\Broadcast\\Best Of");
}

#[test]
fn a_folder_the_words_do_not_name_is_not_offered() {
    let answers = [answer(
        "peer",
        vec![flac(
            "Music\\Somebody Else\\Another Record\\01 Song.flac",
            200,
        )],
    )];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    assert!(
        found.suggestions.is_empty(),
        "the words decide what is offered, and these name nothing here"
    );
}

#[test]
fn a_size_check_that_contradicts_itself_is_hidden_and_counted() {
    // An MP3 claiming 320 kbps that holds a tenth of the bytes 320 implies: S2's strong evidence, hidden.
    let lie = SharedFile {
        path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.mp3".into(),
        size: 900_000,
        extension: "mp3".into(),
        bit_rate: Some(320),
        bit_depth: None,
        sample_rate: Some(44_100),
        length_secs: Some(220),
        locked: false,
    };
    let answers = [answer("liar", vec![lie])];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    assert!(
        found.suggestions.is_empty(),
        "a contradicted file is not offered"
    );
    assert_eq!(found.hidden, 1, "and the page can say one was hidden");
}

#[test]
fn a_lossless_file_too_small_to_be_real_is_ranked_last_but_shown() {
    // A "FLAC" a tenth of the size its sample rate implies: S2 calls this *inferred* — quiet music compresses —
    // so P6's "ranked last or hidden" means ranked last here, not hidden.
    let suspect = SharedFile {
        path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac".into(),
        size: 1_000_000,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(220),
        locked: false,
    };
    let answers = [
        answer("suspect", vec![suspect]),
        answer(
            "clean",
            vec![flac(
                "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
                220,
            )],
        ),
    ];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    assert_eq!(found.suggestions.len(), 2, "both are shown");
    assert_eq!(
        found.suggestions[0].peer.0, "clean",
        "the clean copy ranks first"
    );
    let flagging = &found.suggestions[1];
    assert_eq!(flagging.peer.0, "suspect");
    assert!(
        flagging.verdict.flagged_files > 0,
        "and the page can say why it is last"
    );
    assert_eq!(found.hidden, 0, "an inferred file is not hidden");
}

#[test]
fn a_short_folder_is_flagged_against_its_siblings() {
    let full = |peer: &str| {
        answer(
            peer,
            (1..=10)
                .map(|n| {
                    flac(
                        &format!("Music\\Broadcast\\Tender Buttons\\{n:02} Track.flac"),
                        200,
                    )
                })
                .collect(),
        )
    };
    let short = answer(
        "short",
        vec![flac(
            "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
            220,
        )],
    );
    let answers = [full("a"), full("b"), short];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    let by_peer = |peer: &str| {
        found
            .suggestions
            .iter()
            .find(|suggestion| suggestion.peer.0 == peer)
            .unwrap_or_else(|| panic!("no suggestion from {peer}"))
    };
    assert!(
        by_peer("short").incomplete,
        "one file where siblings hold ten"
    );
    assert!(!by_peer("a").incomplete, "a full folder is not flagged");
}

#[test]
fn a_picked_folder_becomes_a_tracklist_from_its_file_names() {
    let files = vec![
        SourceFile {
            path: "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac".into(),
            size: 1,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(220),
        },
        SourceFile {
            path: "Music\\Broadcast\\Tender Buttons\\02 - Microscopic.flac".into(),
            size: 1,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(200),
        },
        SourceFile {
            path: "Music\\Broadcast\\Tender Buttons\\Black Cat.flac".into(),
            size: 1,
            extension: "flac".into(),
            bit_rate: None,
            bit_depth: Some(16),
            sample_rate: Some(44_100),
            length_secs: Some(180),
        },
    ];

    let tracks = tracklist_of(&files);

    assert_eq!(tracks.len(), 3);
    assert_eq!(tracks[0].position, "1");
    assert_eq!(tracks[0].title, "Paper Girl");
    assert_eq!(tracks[1].position, "2");
    assert_eq!(tracks[1].title, "Microscopic");
    // No number in the name: the file's own place in the folder is the position.
    assert_eq!(tracks[2].position, "3");
    assert_eq!(tracks[2].title, "Black Cat");
    assert_eq!(tracks[0].duration_secs, Some(220));
}

fn file(name: &str) -> SourceFile {
    SourceFile {
        path: format!("Music\\Lorien Testard\\Clair Obscur OST\\{name}"),
        size: 1,
        extension: "flac".into(),
        bit_rate: None,
        bit_depth: Some(16),
        sample_rate: Some(44_100),
        length_secs: Some(200),
    }
}

#[test]
fn a_disc_and_track_file_name_is_one_position_not_the_disc_number_for_every_file() {
    // "1-01 Title" is disc 1, track 1. Read as "1" with the title "01 Title", every file of the disc got the same
    // position and the folder could not become a tracklist ("tracklist has position 1 twice").
    let tracks = tracklist_of(&[
        file("1-01 Lumiere.flac"),
        file("1-02 Maelle.flac"),
        file("2-01 Sciel.flac"),
        file("02-10 Verso.flac"),
    ]);

    let positions: Vec<&str> = tracks.iter().map(|t| t.position.as_str()).collect();
    assert_eq!(positions, ["1-1", "1-2", "2-1", "2-10"]);
    let titles: Vec<&str> = tracks.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(titles, ["Lumiere", "Maelle", "Sciel", "Verso"]);
}

#[test]
fn files_that_read_as_the_same_track_are_numbered_by_file_order_and_flagged() {
    // Two discs flattened into one folder: "01" twice. The folder stays takeable, and the caller can warn.
    let (tracks, renumbered) = tracklist_with_repair(&[
        file("01 Intro.flac"),
        file("02 Verso.flac"),
        file("01 Outro.flac"),
    ]);

    assert!(renumbered);
    let positions: Vec<&str> = tracks.iter().map(|t| t.position.as_str()).collect();
    assert_eq!(positions, ["1", "2", "3"]);
    let titles: Vec<&str> = tracks.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(
        titles,
        ["Intro", "Verso", "Outro"],
        "file order, titles kept"
    );

    let (_, clean) = tracklist_with_repair(&[file("01 Intro.flac"), file("02 Verso.flac")]);
    assert!(!clean, "a folder that numbers itself is left alone");
}

#[test]
fn a_number_dash_name_or_a_date_is_still_not_a_disc_and_track() {
    let tracks = tracklist_of(&[
        file("01-Lumiere.flac"),
        file("2020-05-01 Live.flac"),
        file("2-Step.flac"),
    ]);

    assert_eq!(tracks[0].position, "1");
    assert_eq!(tracks[0].title, "Lumiere");
    // Neither is a disc and track: a four-digit year and "2-Step" read as they did before.
    assert_eq!(tracks[1].position, "2020");
    assert_eq!(tracks[2].position, "2");
}

#[test]
fn a_folder_named_the_way_people_name_them_gives_an_artist_and_a_title() {
    // The last component names the release; the one above it is the artist, when it is there at all.
    assert_eq!(
        guess_credit("Music\\Broadcast\\Tender Buttons"),
        ("Broadcast".to_owned(), "Tender Buttons".to_owned())
    );
    assert_eq!(
        guess_credit("Music\\Various\\Broadcast - Tender Buttons"),
        ("Broadcast".to_owned(), "Tender Buttons".to_owned())
    );
    // Nothing to split: the whole name is the title, and no artist is invented.
    assert_eq!(
        guess_credit("Music\\Tender Buttons"),
        (String::new(), "Tender Buttons".to_owned())
    );
}

#[test]
fn the_words_are_free_text_and_nothing_else_gates_them() {
    // P6: the query is free text, so any non-empty words are a search — there is no shape to validate.
    assert_eq!(
        lookup_query("anything at all"),
        Some("anything at all".to_owned())
    );
    assert_eq!(lookup_query("!!! ???"), Some("!!! ???".to_owned()));
}

fn fetched(title: &str, tracks: &[(&str, &str)]) -> FetchedRelease {
    FetchedRelease {
        discogs: crate::values::DiscogsId(99),
        master_id: None,
        catalog: crate::release::Catalog {
            artist: "Broadcast".to_owned(),
            title: title.to_owned(),
            year: Some(2005),
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
            format: None,
            cover_url: None,
            thumb_url: None,
        },
        tracks: tracks
            .iter()
            .map(|(position, title)| FetchedTrack {
                position: crate::values::Position((*position).to_owned()),
                title: (*title).to_owned(),
                duration: None,
            })
            .collect(),
    }
}

#[test]
fn a_linked_release_ranks_the_folder_holding_more_of_its_tracklist_first() {
    // Two peers share the same album; one folder lost two files. Without a catalog the short folder would only
    // be a guess ("may be short"); the linked tracklist says exactly which tracks are missing.
    let full = answer(
        "full",
        vec![
            flac("Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac", 220),
            flac("Music\\Broadcast\\Tender Buttons\\02 Microscopic.flac", 200),
            flac("Music\\Broadcast\\Tender Buttons\\03 Black Cat.flac", 180),
        ],
    );
    let short = answer(
        "short",
        vec![flac(
            "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
            220,
        )],
    );
    let link = CatalogLink::release(fetched(
        "Tender Buttons",
        &[
            ("1", "Paper Girl"),
            ("2", "Microscopic"),
            ("3", "Black Cat"),
        ],
    ));

    let found = lookup(
        "broadcast tender buttons",
        LookupMode::Release,
        &[short, full],
        rules(),
        MatchRules::default(),
        Some(&link),
    );

    assert_eq!(found.suggestions.len(), 2);
    let by_peer = |peer: &str| {
        found
            .suggestions
            .iter()
            .find(|suggestion| suggestion.peer.0 == peer)
            .unwrap_or_else(|| panic!("no suggestion from {peer}"))
    };
    assert_eq!(
        by_peer("full").covered,
        Some(3),
        "the complete folder holds all three tracks"
    );
    assert_eq!(by_peer("full").coverage, Some(vec![true, true, true]));
    assert!(!by_peer("full").incomplete);
    assert_eq!(by_peer("short").covered, Some(1));
    assert_eq!(
        by_peer("short").coverage,
        Some(vec![true, false, false]),
        "the page can name exactly which tracks are missing"
    );
    assert!(by_peer("short").incomplete);
    assert_eq!(
        found.suggestions[0].peer.0, "full",
        "completeness outranks the peer's willingness"
    );
    assert!(found.catalog.is_some(), "the link travels with the result");
}

#[test]
fn a_linked_track_search_targets_the_one_track_that_was_typed() {
    let link = CatalogLink::track(
        fetched(
            "Tender Buttons",
            &[
                ("1", "Paper Girl"),
                ("2", "Microscopic"),
                ("3", "Black Cat"),
            ],
        ),
        "paper girl",
    );
    assert_eq!(
        link.track.as_ref().map(|track| track.title.as_str()),
        Some("Paper Girl")
    );
    assert_eq!(link.tracks.len(), 1);

    let answers = [answer(
        "peer",
        vec![
            flac("Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac", 220),
            flac("Music\\Broadcast\\Tender Buttons\\02 Microscopic.flac", 200),
        ],
    )];

    let found = lookup(
        "broadcast tender buttons paper girl",
        LookupMode::Track,
        &answers,
        rules(),
        MatchRules::default(),
        Some(&link),
    );

    assert_eq!(found.suggestions.len(), 1, "{:?}", found.suggestions);
    assert!(
        found.suggestions[0].name.contains("Paper Girl"),
        "the typed track is the one offered"
    );
    assert_eq!(found.suggestions[0].coverage, Some(vec![true]));
    assert_eq!(found.suggestions[0].covered, Some(1));
}

#[test]
fn a_typed_track_the_pressing_does_not_list_still_uses_the_release_artist() {
    let link = CatalogLink::track(fetched("Tender Buttons", &[("1", "Paper Girl")]), "Bonus");

    assert!(link.track.is_none(), "no catalog track matches the typo");
    assert!(
        link.tracks.is_empty(),
        "nothing to state coverage against, so the page falls back to the files it sees"
    );
    assert_eq!(link.basis.artist, "Broadcast");
    assert_eq!(link.basis.title, "Bonus");
}

#[test]
fn a_well_known_album_is_found_the_way_peers_actually_name_it() {
    // The report's search: Michael Jackson — Thriller. A peer folder carries the artist and the album, and the file
    // names carry apostrophes and punctuation. Free-text matching must still see all three words.
    let answers = [answer(
        "peer",
        vec![
            flac(
                "Music\\Michael Jackson\\Thriller\\01 - Wanna Be Startin' Somethin'.flac",
                362,
            ),
            flac(
                "Music\\Michael Jackson\\Thriller\\02 - Baby Be Mine.flac",
                260,
            ),
            flac(
                "Music\\Michael Jackson\\Thriller (1982) [FLAC]\\09 - Thriller.flac",
                358,
            ),
        ],
    )];

    let found = run("Michael Jackson Thriller", LookupMode::Release, &answers);

    assert_eq!(
        found.suggestions.len(),
        2,
        "both folders name the record: {:?}",
        found.suggestions
    );
    assert!(
        found
            .suggestions
            .iter()
            .all(|suggestion| suggestion.match_score >= 1000),
        "every word is in each folder"
    );
    assert_eq!(found.peers, 1, "and the page can say a peer answered");
    assert_eq!(found.files, 3);
}

#[test]
fn a_linked_release_is_found_by_its_track_names_even_when_the_folder_never_names_it() {
    // The peer files the album as "Music\Broadcast" and numbers the files: no "Tender Buttons" anywhere. The
    // catalog's track names are the evidence, which is what linking buys.
    let answers = [answer(
        "peer",
        vec![
            flac("Music\\Broadcast\\01 Paper Girl.flac", 220),
            flac("Music\\Broadcast\\02 Microscopic.flac", 200),
            flac("Music\\Broadcast\\03 Black Cat.flac", 180),
        ],
    )];
    let link = CatalogLink::release(fetched(
        "Tender Buttons",
        &[
            ("1", "Paper Girl"),
            ("2", "Microscopic"),
            ("3", "Black Cat"),
        ],
    ));

    let found = lookup(
        "broadcast tender buttons",
        LookupMode::Release,
        &answers,
        rules(),
        MatchRules::default(),
        Some(&link),
    );
    assert_eq!(
        found.suggestions.len(),
        1,
        "the track names make it the release"
    );
    assert_eq!(found.suggestions[0].covered, Some(3));
    assert!(
        run("broadcast tender buttons", LookupMode::Release, &answers)
            .suggestions
            .is_empty(),
        "without the link, the words alone do not find it"
    );

    // A folder with the same track names but the wrong artist is not accepted on coverage alone.
    let wrong_artist = [answer(
        "other",
        vec![
            flac("Music\\Somebody Else\\01 Paper Girl.flac", 220),
            flac("Music\\Somebody Else\\02 Microscopic.flac", 200),
            flac("Music\\Somebody Else\\03 Black Cat.flac", 180),
        ],
    )];
    let found = lookup(
        "broadcast tender buttons",
        LookupMode::Release,
        &wrong_artist,
        rules(),
        MatchRules::default(),
        Some(&link),
    );
    assert!(
        found.suggestions.is_empty(),
        "the artist still has to be somewhere in the folder"
    );
}

#[test]
fn a_search_without_a_link_has_no_coverage_to_show() {
    let answers = [answer(
        "peer",
        vec![flac(
            "Music\\Broadcast\\Tender Buttons\\01 Paper Girl.flac",
            220,
        )],
    )];

    let found = run("broadcast tender buttons", LookupMode::Release, &answers);

    assert!(found.catalog.is_none());
    assert_eq!(found.suggestions[0].covered, None);
    assert_eq!(found.suggestions[0].coverage, None);
}
