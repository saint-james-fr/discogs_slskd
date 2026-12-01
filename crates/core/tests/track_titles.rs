//! Track titles: recognising one an import took from a file name, and pairing file names with Discogs titles.
//!
//! The pairing is the legacy strategy from `src/discogs/tracklist-repair.ts`: compare file NAMES, never positions, and
//! borrow titles from another pressing of the same master when an edition has only numbers.
#![cfg(test)]

use dss_core::store::open_in_memory;

/// The titles the import wrote from file names. Every one of these is a real row on this library.
#[test]
fn a_title_that_is_really_a_filename_is_recognised() {
    let cases = [
        ("black - 01 make it hard", "2000 Black", "Make It Hard"),
        (
            "CD01 01. Landslide - Hear My People",
            "Various",
            "Out Patients 2",
        ),
        (
            "Nubian Mindz - Urban Beats (Original)",
            "Nubian Mindz",
            "Urban Beats",
        ),
        (
            "IG Culture - Likwid Biskit Presents Anthology- then & now - 03 03 Complete Worries",
            "Likwid Biskit",
            "Complete Worries / Senõr Yesterday (Sick To My Stomach)",
        ),
        ("Seiji - Silver Blossom", "Seiji", "Into The Now"),
    ];
    for (title, artist, album) in cases {
        assert!(
            dss_core::library::track_title::title_looks_like_a_filename(title, artist, album),
            "{title:?} should be recognised as a filename"
        );
    }
}

/// Titles that legitimately contain a hyphen or a number. Overwriting one of these would be worse than leaving a bad
/// title in place, so the rule has to leave them alone.
#[test]
fn a_real_title_is_not_mistaken_for_a_filename() {
    let cases = [
        ("Make It Hard", "2000 Black", "Make It Hard"),
        ("Stay - Go", "Someone", "Album"),
        ("Part 1 - Part 2", "Someone", "Album"),
        ("Urban Beats (Original)", "Nubian Mindz", "Urban Beats"),
        ("Give Some More", "Solution", "Fully Interlocking"),
        ("1999", "Someone", "Album"),
        ("Song For My Lady", "McCoy Tyner", "Song For My Lady"),
        ("Do What Makes You Feel Good", "Someone", "Album"),
    ];
    for (title, artist, album) in cases {
        assert!(
            !dss_core::library::track_title::title_looks_like_a_filename(title, artist, album),
            "{title:?} is a real title and must be left alone"
        );
    }
}

#[test]
fn a_polluted_title_is_repaired_by_stripping_the_filename_prefix() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Nubian Mindz', 'Urban Beats', '[]', '[]', 'collection', 1, 'not_hunted', 2, 2, 0, 2, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    for (position, title) in [
        ("A1", "Urban Beats (Original)"),
        ("A2", "Nubian Mindz - Urban Beats (Remix)"),
    ] {
        conn.execute(
            "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
             VALUES (1, ?1, 0, ?2, 1, 'missing')",
            rusqlite::params![position, title],
        )
        .unwrap();
    }

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 1, "the polluted one was rewritten");
    let a2: String = conn
        .query_row(
            "SELECT title FROM tracks WHERE release_id = 1 AND position = 'A2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(a2, "Urban Beats (Remix)", "the prefix is gone");
    let a1: String = conn
        .query_row(
            "SELECT title FROM tracks WHERE release_id = 1 AND position = 'A1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(a1, "Urban Beats (Original)", "the clean title is untouched");
}

#[test]
fn a_repeated_position_is_collapsed_rather_than_left() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Someone', 'An Album', '[]', '[]', 'collection', 1, 'not_hunted', 1, 1, 0, 1, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    // A numbered folder and a numbered file produced the number twice; the words after it are the real title.
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
         VALUES (1, 'A1', 0, '03 03 Complete Worries', 1, 'missing')",
        [],
    )
    .unwrap();

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 1);
    let title: String = conn
        .query_row("SELECT title FROM tracks WHERE release_id = 1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "Complete Worries", "the doubled number is gone");
}

#[test]
fn a_title_no_rule_can_repair_is_counted_not_invented() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Someone', 'An Album', '[]', '[]', 'collection', 1, 'not_hunted', 1, 1, 0, 1, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    // Looks like a filename by its extension, but nothing in it can be stripped safely.
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
         VALUES (1, 'A1', 0, 'Track 05.mp3', 1, 'missing')",
        [],
    )
    .unwrap();

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 0, "nothing was guessed at");
    assert_eq!(repair.needs_fetch, 1, "the release is reported instead");
    let title: String = conn
        .query_row("SELECT title FROM tracks WHERE release_id = 1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "Track 05.mp3", "the bad title is left as it was");
}

/// Folding is what lets a file name be compared with a Discogs title: without it `São Paulo` never matches
/// `Sao Paulo`, which is most of a Brazilian or French collection.
#[test]
fn folding_ignores_accents_case_and_punctuation() {
    use dss_core::library::track_title::fold_text;
    assert_eq!(fold_text("São Paulo"), "sao paulo");
    assert_eq!(fold_text("SAO PAULO"), "sao paulo");
    assert_eq!(fold_text("Corazón"), "corazon");
    assert_eq!(
        fold_text("Jean-Michel  Jean-Louis"),
        "jean michel jean louis"
    );
    assert_eq!(fold_text("Bémbé Ségué"), "bembe segue");
    assert_eq!(fold_text("  "), "");
}

/// The key a file name is compared by: its position and extension removed, the rest folded.
#[test]
fn a_file_name_key_drops_the_position_and_the_extension() {
    use dss_core::library::track_title::file_key;
    assert_eq!(file_key("02 - Body and Soul.flac"), "body and soul");
    assert_eq!(file_key("1-06 Easing.flac"), "easing");
    assert_eq!(file_key("A1 - Soul Village.flac"), "soul village");
    assert_eq!(file_key("05 São Paulo.flac"), "sao paulo");
}

/// The note after a title tells two mixes apart, so the key keeps it. Dropping it would pair a mix with its edit.
#[test]
fn a_mix_note_stays_in_the_key() {
    use dss_core::library::track_title::file_key;
    assert_ne!(
        file_key("07 - Empty Faces (single version).flac"),
        file_key("06 - Empty Faces.flac")
    );
    assert!(file_key("07 - Empty Faces (single version).flac").contains("single version"));
}

fn dt(position: &str, title: &str) -> domain::FetchedTrack {
    domain::FetchedTrack {
        position: domain::Position(position.to_owned()),
        title: title.to_owned(),
        duration: None,
    }
}

/// Two pressings of one record: same number of tracks, same sides, same count per side. That is the shape test,
/// because exact positions differ between editions.
#[test]
fn two_pressings_of_one_record_share_their_sides() {
    use dss_core::library::track_title::same_sides_as;
    let a: Vec<String> = ["A1", "A2", "B1", "B2"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let b: Vec<String> = ["A1", "A2", "B1", "B2"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let c: Vec<String> = ["A1", "A2", "A3", "B1"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();

    assert!(same_sides_as(&a, &b), "identical sides");
    assert!(
        !same_sides_as(&a, &c),
        "a side with a different count is another record"
    );
    assert!(
        !same_sides_as(&a, &a[..3]),
        "a different number of tracks is another record"
    );
}

#[test]
fn a_digital_release_has_no_sides_to_compare() {
    use dss_core::library::track_title::same_sides_as;
    let digital: Vec<String> = ["1", "2", "3"].iter().map(|s| (*s).to_owned()).collect();
    assert!(
        !same_sides_as(&digital, &digital),
        "numeric positions name no side"
    );
}

/// The files decide the order: a record is filed in playing order while Discogs lists the sides one after another.
#[test]
fn a_tracklist_matches_the_files_in_either_direction() {
    use dss_core::library::track_title::ordered_to_files;
    let candidate = vec![dt("A1", "One"), dt("A2", "Two"), dt("B1", "Three")];
    let keys: Vec<String> = ["one", "two", "three"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let reversed: Vec<String> = ["three", "two", "one"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();
    let wrong: Vec<String> = ["one", "three", "two"]
        .iter()
        .map(|s| (*s).to_owned())
        .collect();

    assert_eq!(
        ordered_to_files(&candidate, &keys),
        Some(candidate.iter().map(|t| t.title.clone()).collect())
    );
    let back = ordered_to_files(&candidate, &reversed).expect("matches backwards");
    assert_eq!(
        back,
        vec!["Three".to_owned(), "Two".to_owned(), "One".to_owned()]
    );
    assert_eq!(
        ordered_to_files(&candidate, &wrong),
        None,
        "a different order names different tracks"
    );
}

/// A pressing that names only part of the folder proves nothing about the rest, so it must not be borrowed from.
#[test]
fn a_tracklist_that_does_not_name_every_file_is_rejected() {
    use dss_core::library::track_title::ordered_to_files;
    let candidate = vec![dt("A1", "One"), dt("A2", "Something Else")];
    let keys: Vec<String> = ["one", "two"].iter().map(|s| (*s).to_owned()).collect();
    assert_eq!(ordered_to_files(&candidate, &keys), None);
}

/// The pairing this library needs: a file name that repeats the artist, or drops a mix note, still names its title.
#[test]
fn a_release_is_paired_with_its_files_by_name() {
    use dss_core::library::track_title::{align_titles, file_key, file_key_of_title};
    let names = [
        "CD01 01. Landslide - Hear My People.flac",
        "CD01 07. Les Gammas - Fez.flac",
        "02 - Body and Soul.flac",
    ];
    let files: Vec<String> = names.iter().map(|name| file_key(name)).collect();
    let titles: Vec<String> = ["Hear My People", "Fez", "Body and Soul (Original Mix)"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(
        align_titles(&titles, &files),
        Some(vec![Some(0), Some(1), Some(2)]),
        "the artist prefix and the mix note do not hide the title"
    );
}

/// A record is filed in playing order while Discogs lists the sides one after another.
#[test]
fn the_pairing_is_tried_in_both_directions() {
    use dss_core::library::track_title::{align_titles_either_way, file_key, file_key_of_title};
    let files: Vec<String> = ["03 - Three.flac", "02 - Two.flac", "01 - One.flac"]
        .iter()
        .map(|name| file_key(name))
        .collect();
    let titles: Vec<String> = ["One", "Two", "Three"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(
        align_titles_either_way(&titles, &files),
        Some(vec![Some(2), Some(1), Some(0)])
    );
}

/// Another edition with the same number of tracks names none of these files, so nothing is borrowed from it.
#[test]
fn another_edition_with_other_titles_is_refused() {
    use dss_core::library::track_title::{align_titles_either_way, file_key, file_key_of_title};
    let files: Vec<String> = ["01 - One.flac", "02 - Two.flac", "03 - Three.flac"]
        .iter()
        .map(|name| file_key(name))
        .collect();
    let titles: Vec<String> = ["Alpha", "Beta", "Gamma"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(align_titles_either_way(&titles, &files), None);
}

/// A folder missing one track is still recognisable: its three named files pair, the fourth stays alone.
#[test]
fn one_unpaired_file_is_tolerated_and_two_are_not() {
    use dss_core::library::track_title::{align_titles, file_key, file_key_of_title};
    let files: Vec<String> = [
        "01 - One.flac",
        "02 - Two.flac",
        "03 - Three.flac",
        "04 - Bonus.flac",
    ]
    .iter()
    .map(|name| file_key(name))
    .collect();
    let titles: Vec<String> = ["One", "Two", "Three"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(
        align_titles(&titles, &files),
        Some(vec![Some(0), Some(1), Some(2), None])
    );

    let smaller: Vec<String> = ["One", "Two"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();
    assert_eq!(
        align_titles(&smaller, &files),
        None,
        "two unknown files is another edition"
    );
}

/// A title that is a whole word only at the end of a name matches; one that merely shares letters does not.
#[test]
fn a_short_title_matches_a_word_not_a_substring() {
    use dss_core::library::track_title::{align_titles, file_key, file_key_of_title};
    let files: Vec<String> = ["01 - Stone.flac"]
        .iter()
        .map(|name| file_key(name))
        .collect();
    let one: Vec<String> = ["One"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();
    assert_eq!(align_titles(&one, &files), None);

    let fez: Vec<String> = ["Fez"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();
    let fez_file: Vec<String> = ["07 - Les Gammas - Fez.flac"]
        .iter()
        .map(|name| file_key(name))
        .collect();
    assert_eq!(align_titles(&fez, &fez_file), Some(vec![Some(0)]));
}

/// A release with only some tracks filed has no sequence to align, but each file it holds can still be named.
#[test]
fn a_partial_folder_is_paired_one_file_at_a_time() {
    use dss_core::library::track_title::{file_key, file_key_of_title, match_titles_by_name};
    let files: Vec<String> = ["01 Climax V 1.1.flac"]
        .iter()
        .map(|name| file_key(name))
        .collect();
    let titles: Vec<String> = ["Climax V 1.1", "Radio"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(
        match_titles_by_name(&titles, &files),
        vec![Some(0)],
        "the one file that is there is named by the one title that fits"
    );
}

/// Two files both fitting one title is ambiguous: neither is changed.
#[test]
fn two_files_for_one_title_are_left_alone() {
    use dss_core::library::track_title::{file_key, file_key_of_title, match_titles_by_name};
    let files: Vec<String> = [
        "01 - Complete Worries.flac",
        "02 - Someone - Complete Worries.flac",
    ]
    .iter()
    .map(|name| file_key(name))
    .collect();
    let titles: Vec<String> = ["Complete Worries"]
        .iter()
        .map(|title| file_key_of_title(title))
        .collect();

    assert_eq!(match_titles_by_name(&titles, &files), vec![None, None]);
}
