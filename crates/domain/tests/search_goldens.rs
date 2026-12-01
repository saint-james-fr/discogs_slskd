//! Today's search tables, ported as data (M2-U2). One section per legacy test file.
//!
//! Cases not here, and where they went:
//! - `search-scoring` ranking (tier order, floor, tie-breaks, partial copies, one folder per peer, the cap):
//!   M2-U3, with acquisition rank.
//! - `search-retry-shorter-query` "stops at the first query that answers" and "the search row names the query
//!   that answered": M2-U5 scenarios; the ladder itself is here.
//! - `album-coverage` batched read and `libraryCoversTracklist`: a store read in today's app; here coverage is
//!   one pure function, so the single case covers both. `releasesWithFillableGap` moves to P8 (M4).
//! - `track-alignment` row kinds (stale index, gap, skipped) and the download join: the release page builds rows
//!   from `Track`s in M2-U7; the file-to-position mapping they rest on is here.
#![cfg(test)]

use domain::search::{
    Basis, FULL_MATCH, MatchMode, MatchRules, PeerAnswer, SharedFile, best_match, classify,
    cover_tracklist, extension_of, folders_of, library_stem, loose_track_key, match_folder,
    normalize_for_match, release_queries, search_text, search_text_variants, strip_discogs_suffix,
    track_key, track_queries,
};
use domain::{PeerName, QualityTier};

const STRICT: MatchRules = MatchRules {
    mode: MatchMode::Strict,
    catalog_signal: true,
};
const LOOSE: MatchRules = MatchRules {
    mode: MatchMode::Loose,
    catalog_signal: true,
};

fn basis(artist: &str, title: &str, catalog: &str) -> Basis {
    Basis {
        artist: artist.to_owned(),
        title: title.to_owned(),
        catalog_number: catalog.to_owned(),
    }
}

fn daft_punk() -> Basis {
    basis("Daft Punk", "Discovery", "VIRGIN 1234")
}

const DAFT_FOLDER: &str = "music daft punk discovery 01 one more time";

fn file(path: &str, extension: &str, bit_rate: Option<u32>) -> SharedFile {
    SharedFile {
        path: path.to_owned(),
        size: 1000,
        extension: extension.to_owned(),
        bit_rate,
        bit_depth: None,
        sample_rate: None,
        length_secs: None,
        locked: false,
    }
}

fn answer(files: Vec<SharedFile>) -> PeerAnswer {
    PeerAnswer {
        peer: PeerName("peer-a".to_owned()),
        files,
        free_slot: true,
        upload_speed: 500,
        queue_length: 0,
    }
}

// --- normalize ---

#[test]
fn discogs_suffix() {
    for (artist, expected) in [
        ("Garage (2)", "Garage"),
        ("Mirage (23)", "Mirage"),
        ("Cosmosis (2)", "Cosmosis"),
        ("Daft Punk", "Daft Punk"),
        ("Various", "Various"),
        ("Saved (Live)", "Saved (Live)"),
    ] {
        assert_eq!(strip_discogs_suffix(artist), expected, "{artist}");
    }
}

#[test]
fn normalize_for_matching() {
    for (text, expected) in [
        ("Beyoncé!", "beyonce"),
        ("  Daft   Punk ", "daft punk"),
        ("Domu Feat. Face", "domu"),
        ("Dego ft Kaidi Tatham", "dego"),
        ("Artist featuring Someone", "artist"),
        // Not a clause: "ft" must be its own word, "Feat" at the very start has nothing before it.
        ("Daft Punk", "daft punk"),
        ("Fta Crew", "fta crew"),
        ("Feat. Someone", "feat someone"),
    ] {
        assert_eq!(normalize_for_match(text), expected, "{text}");
    }
}

// --- search-scoring: queries ---

#[test]
fn full_query() {
    assert_eq!(search_text("Daft Punk", "Discovery"), "daft punk discovery");
    assert_eq!(search_text("Various", "Fabric 01"), "fabric 01");
    assert_eq!(search_text("Carthago (2)", "Ozono"), "carthago ozono");
}

#[test]
fn query_variants() {
    for (artist, title, expected) in [
        (
            "Alex Attias & Ed Motta",
            "Patinete / Sus 4 Jam",
            vec![
                "alex attias ed motta patinete sus 4 jam",
                "alex attias patinete",
            ],
        ),
        (
            "The Buggles",
            "Video Killed The Radio Star",
            vec![
                "the buggles video killed the radio star",
                "buggles video killed the radio star",
            ],
        ),
        ("Daft Punk", "Discovery", vec!["daft punk discovery"]),
        (
            "Various",
            "2000 Black: Good Good 2",
            vec!["2000 black good good 2"],
        ),
        (
            "Carthago (2) = Carthago (2)",
            "Ozono",
            vec!["carthago carthago ozono", "carthago ozono"],
        ),
    ] {
        assert_eq!(
            search_text_variants(artist, title),
            expected,
            "{artist} - {title}"
        );
    }
}

// --- search-retry-shorter-query (the ladder) and S8 ---

#[test]
fn ladder_falls_back_to_the_a_side_under_the_first_artist() {
    assert_eq!(
        release_queries("Alex Attias & Ed Motta", "Patinete / Sus 4 Jam", None),
        [
            "alex attias ed motta patinete sus 4 jam",
            "alex attias patinete"
        ]
    );
}

#[test]
fn remembered_query_comes_first_and_is_not_repeated() {
    assert_eq!(
        release_queries(
            "Alex Attias & Ed Motta",
            "Patinete / Sus 4 Jam",
            Some("alex attias patinete")
        ),
        [
            "alex attias patinete",
            "alex attias ed motta patinete sus 4 jam"
        ]
    );
    assert_eq!(
        release_queries(
            "Daft Punk",
            "Discovery",
            Some("daft punk discovery remaster")
        ),
        ["daft punk discovery remaster", "daft punk discovery"]
    );
    assert_eq!(
        release_queries("Daft Punk", "Discovery", Some("  ")),
        ["daft punk discovery"]
    );
}

#[test]
fn track_queries_start_from_the_remembered_one() {
    assert_eq!(
        track_queries("Sonya Spence", "Pure Love", None),
        ["sonya spence pure love"]
    );
    assert_eq!(
        track_queries(
            "Sonya Spence",
            "Pure Love",
            Some("sonya spence pure love 12")
        ),
        ["sonya spence pure love 12", "sonya spence pure love"]
    );
    assert_eq!(track_queries("Various", "Pure Love", None), ["pure love"]);
}

#[test]
fn typed_query_basis() {
    let typed = Basis::typed("Kerri Chandler - Track 1");
    assert_eq!(typed.artist, "kerri chandler");
    assert_eq!(typed.title, "Track 1");
    assert_eq!(typed.catalog_number, "");

    let typed = Basis::typed("kerri chandler track 1");
    assert_eq!(typed.artist, "");
    assert_eq!(typed.title, "kerri chandler track 1");
}

// --- search-scoring: classification and folders ---

#[test]
fn audio_classification() {
    for (path, extension, bit_rate, expected) in [
        ("a\\01.flac", "flac", None, Some(QualityTier::Flac)),
        ("a\\01.wav", "wav", None, Some(QualityTier::Wav)),
        ("a\\01.mp3", "mp3", Some(320), Some(QualityTier::Mp3High)),
        ("a\\01.mp3", "mp3", Some(192), Some(QualityTier::Mp3Low)),
        ("a\\01.mp3", "mp3", None, Some(QualityTier::Other)),
        // A VBR V0 or V1 average is 320-grade, not low.
        ("a\\01.mp3", "mp3", Some(244), Some(QualityTier::Mp3High)),
        ("a\\01.mp3", "mp3", Some(280), Some(QualityTier::Mp3High)),
        ("a\\01.mp3", "mp3", Some(220), Some(QualityTier::Mp3High)),
        ("a\\01.mp3", "mp3", Some(219), Some(QualityTier::Mp3Low)),
        ("a\\01.mp3", "mp3", Some(128), Some(QualityTier::Mp3Low)),
        ("a\\cover.jpg", "jpg", None, None),
        ("a\\album.log", "log", None, None),
        ("a\\01 Track.flac", "", None, Some(QualityTier::Flac)),
    ] {
        assert_eq!(
            classify(path, extension, bit_rate),
            expected,
            "{path} {bit_rate:?}"
        );
    }
    assert_eq!(extension_of("a\\01 Track.FLAC", ""), "flac");
}

#[test]
fn folders_group_audio_files_under_the_dominant_tier() {
    let folders = folders_of(&[answer(vec![
        file("Music\\Daft Punk\\Discovery\\01.flac", "flac", None),
        file("Music\\Daft Punk\\Discovery\\02.flac", "flac", None),
        file("Music\\Daft Punk\\Discovery\\cover.jpg", "jpg", None),
        file("Music\\Daft Punk\\Discovery\\03.mp3", "mp3", Some(320)),
    ])]);
    assert_eq!(folders.len(), 1);
    assert_eq!(folders[0].directory, "Music\\Daft Punk\\Discovery");
    assert_eq!(folders[0].files.len(), 3);
    assert_eq!(folders[0].tier, QualityTier::Flac);
}

#[test]
fn folder_text_is_the_path_and_the_title_alone_is_not_the_artist() {
    let folders = folders_of(&[answer(vec![file(
        "Music\\Kraftwerk - Minimum Maximum\\Trans Europe Express.flac",
        "flac",
        None,
    )])]);
    assert_eq!(folders[0].folder_text, "music kraftwerk minimum maximum");
    let result = match_folder(
        &folders[0].folder_text,
        "",
        &basis("Kraftwerk", "Trans Europe Express", ""),
        STRICT,
    );
    assert!(!result.passes);
}

#[test]
fn folders_keep_the_extension_from_the_file_name() {
    let folders = folders_of(&[answer(vec![file("Music\\X\\01 Track.MP3", "", Some(320))])]);
    assert_eq!(folders[0].files[0].file.extension, "mp3");
}

#[test]
fn locked_files_never_make_a_folder() {
    let mut locked = file("Music\\X\\01.flac", "flac", None);
    locked.locked = true;
    assert!(folders_of(&[answer(vec![locked])]).is_empty());
}

// --- search-scoring: matching ---

#[test]
fn strict_needs_artist_and_title_as_whole_words() {
    assert!(match_folder(DAFT_FOLDER, "", &daft_punk(), STRICT).passes);
    assert!(!match_folder("music discovery only", "", &daft_punk(), STRICT).passes);
    assert!(!match_folder("music daft punk unrelated", "", &daft_punk(), STRICT).passes);
    assert!(!match_folder("daft punk rediscovery", "", &daft_punk(), STRICT).passes);
}

#[test]
fn loose_accepts_most_words() {
    assert!(match_folder("daft punk discovery remastered", "", &daft_punk(), LOOSE).passes);
    assert!(!match_folder("daft unrelated", "", &daft_punk(), LOOSE).passes);
}

#[test]
fn catalog_number_is_a_bonus_and_can_be_turned_off() {
    let with = match_folder("daft punk discovery virgin 1234", "", &daft_punk(), STRICT);
    let without = match_folder(DAFT_FOLDER, "", &daft_punk(), STRICT);
    assert!(with.score > without.score);
    assert!(with.catalog_hit);
    assert_eq!(without.score, FULL_MATCH);

    let off = MatchRules {
        catalog_signal: false,
        ..STRICT
    };
    assert!(!match_folder("daft punk discovery virgin 1234", "", &daft_punk(), off).catalog_hit);
}

#[test]
fn various_matches_on_title_only() {
    let compilation = basis("Various", "Fabric 01", "");
    assert!(match_folder("fabric 01 mixed", "", &compilation, STRICT).passes);
}

#[test]
fn the_title_may_be_in_the_file_names_but_the_artist_may_not() {
    let cameo = basis("Cameo", "She's Mine", "");
    assert!(match_folder("music cameo", "01 she s mine 02 word up", &cameo, STRICT).passes);
    assert!(!match_folder("music unfinished 1985", "cameo she s mine", &cameo, STRICT).passes);
}

#[test]
fn a_side_and_first_artist_spellings_match() {
    let attias = basis("Alex Attias & Ed Motta", "Patinete / Sus 4 Jam", "");
    assert!(match_folder("music alex attias ed motta patinete", "", &attias, STRICT).passes);
    let buggles = basis("The Buggles", "Video Killed The Radio Star", "");
    assert!(
        match_folder(
            "music buggles video killed the radio star",
            "",
            &buggles,
            STRICT
        )
        .passes
    );
    let duo = basis("Cappra & Devoe", "You Are Everything To Me", "");
    assert!(match_folder("music cappra you are everything to me", "", &duo, STRICT).passes);
}

#[test]
fn a_typed_query_without_an_artist_needs_only_the_title() {
    let typed = basis("", "kerri chandler track 1", "");
    assert!(match_folder("kerri chandler track 1 bigga mix", "", &typed, STRICT).passes);
    assert!(!match_folder("someone else entirely", "", &typed, STRICT).passes);
}

#[test]
fn typed_words_rescue_a_misnamed_release_and_never_lower_a_good_match() {
    let folder = "kerri chandler kerri chandler track 1 bigga mix";
    let misnamed = basis("risksoundsystem", "Tsiy (Kerri Chandler Instrumental)", "");
    let typed = Basis::typed("kerri chandler track 1");
    assert!(!best_match(folder, "", &misnamed, None, STRICT).passes);
    assert!(best_match(folder, "", &misnamed, Some(&typed), STRICT).passes);

    let correct = basis("kerri chandler", "track 1", "");
    let result = best_match(folder, "", &correct, Some(&typed), STRICT);
    assert!(result.passes);
    assert_eq!(result.mode, MatchMode::Strict);
    assert!(!result.catalog_hit);
}

// --- track-key ---

#[test]
fn credited_variant_pairs_vinyl_credit_with_plain_digital() {
    use domain::search::is_credited_variant;

    let artist = Some("Sean P.");
    let with_credit = library_stem("03 - king david - trinidad rock.mp3", artist);
    let plain = library_stem("1-03 Trinidad Rock.flac", artist);
    assert_eq!(with_credit, "king david trinidad rock");
    assert_eq!(plain, "trinidad rock");
    assert!(is_credited_variant(&with_credit, &plain));

    assert!(is_credited_variant(
        "jimmy spencer summertime",
        "summertime"
    ));
    assert!(!is_credited_variant("artist intro", "intro"));
    assert!(!is_credited_variant(
        "a b c d e trinidad rock",
        "trinidad rock"
    ));
    assert!(is_credited_variant(
        "a b c d trinidad rock",
        "trinidad rock"
    ));
    assert!(!is_credited_variant(
        "artist trinidad rocksteady",
        "trinidad rock"
    ));
    assert!(!is_credited_variant(
        "trinidad rock part two",
        "trinidad rock"
    ));
}

#[test]
fn library_stem_strips_every_position_notation() {
    let spence = Some("Sonya Spence");
    let sean = Some("Sean P.");
    let gil = Some("Gil Scott-Heron");
    assert_eq!(
        library_stem("A1 - Pure Love.mp3", spence),
        library_stem("1 Pure Love.mp3", spence)
    );
    assert_eq!(
        library_stem("B3 - I Belong To You.mp3", spence),
        library_stem("8 I Belong To You.mp3", spence)
    );
    for (path, artist, expected) in [
        ("A1 - Pure Love.mp3", spence, "pure love"),
        ("1-03 Trinidad Rock.flac", sean, "trinidad rock"),
        ("2-11 Track.flac", sean, "track"),
        ("01 - Free Will.flac", gil, "free will"),
        ("1. Track.flac", gil, "track"),
        ("1 Track.flac", gil, "track"),
        ("01 - Another Night.flac", spence, "another night"),
        ("02 - Back In Time.flac", spence, "back in time"),
        ("03 - Close To You.flac", spence, "close to you"),
        ("04 - Don't Stop.flac", spence, "don t stop"),
        ("A1 - Pure Love (2).mp3", spence, "pure love"),
        ("1-03 Trinidad Rock (2).flac", sean, "trinidad rock"),
        ("A1.flac", spence, "a1"),
    ] {
        assert_eq!(library_stem(path, artist), expected, "{path}");
    }
}

#[test]
fn track_keys_are_unchanged_by_the_position_strip() {
    assert_eq!(
        track_key("01 - Free Will.flac", Some("Gil Scott-Heron")),
        "free will"
    );
    assert_eq!(
        loose_track_key("1-01 Listen.mp3", Some("Leon Lowman")),
        "listen"
    );
    assert_eq!(
        track_key(
            "Music\\Gil\\01 Gil Scott-Heron - Free Will.flac",
            Some("Gil Scott-Heron")
        ),
        "free will"
    );
    // Four digits are a title, not a track number.
    assert_eq!(track_key("1999.flac", None), "1999");
}

// --- album-coverage and track-alignment ---

#[test]
fn coverage_counts_tracks_with_a_file() {
    assert_eq!(
        cover_tracklist(&["Ba Ba"], &["01 Aba Ba Ba.flac"]),
        [Some(0)]
    );
    assert_eq!(
        cover_tracklist(&["One", "Two"], &["/lib/01 One.flac"]),
        [Some(0), None]
    );
    assert_eq!(
        cover_tracklist(&["One", "Two"], &["/lib/01 One.flac", "/lib/02 Two.flac"]),
        [Some(0), Some(1)]
    );
    assert_eq!(
        cover_tracklist(&[], &["/lib/01 One.flac"]),
        Vec::<Option<usize>>::new()
    );
}

#[test]
fn coverage_matches_a_full_peer_path_by_its_file_name() {
    assert_eq!(
        cover_tracklist(
            &["One", "Two"],
            &["@@peer\\folder\\02 Two.flac", "01 One.flac"]
        ),
        [Some(1), Some(0)]
    );
}

#[test]
fn coverage_does_not_let_the_album_name_steal_a_file() {
    let titles = ["Rose in the Dark", "One Love"];
    let paths = [
        "Album\\01 One Love - Rose in the Dark.flac",
        "Album\\02 One Love - One Love.flac",
    ];
    assert_eq!(cover_tracklist(&titles, &paths), [Some(0), Some(1)]);
}

#[test]
fn coverage_allows_a_short_note_and_a_reissue_note() {
    assert_eq!(
        cover_tracklist(&["Shine On (Remastered)"], &["01 Shine On.flac"]),
        [Some(0)]
    );
    assert_eq!(
        cover_tracklist(&["Shine On"], &["01 Shine On (Live).flac"]),
        [Some(0)]
    );
    assert_eq!(
        cover_tracklist(&["Shine On"], &["01 Shine On Live In Paris 1995.flac"]),
        [None]
    );
    assert_eq!(
        cover_tracklist(&["Tech-No Jazz"], &["01 Tech No Jaz.flac"]),
        [Some(0)]
    );
}
