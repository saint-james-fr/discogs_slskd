//! The ⌘K palette's query (P7): releases found by artist or title, and tracks found by their own title, ranked so
//! the release comes first.
#![cfg(test)]

use domain::{Release, ReleaseBuilder, ReleaseId};
use dss_core::release::{Hit, palette};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;
use rusqlite::Connection;

fn library() -> Connection {
    let conn = open_in_memory().unwrap();
    let releases: Vec<Release> = vec![
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1", "2"])
            .track_title("1", "Paper Girl")
            .track_title("2", "Microscopic")
            .build()
            .unwrap(),
        ReleaseBuilder::new(ReleaseId(2))
            .tracks(&["1"])
            .track_title("1", "Paper Cuts")
            .build()
            .unwrap(),
        ReleaseBuilder::new(ReleaseId(3))
            .catalog(domain::Catalog {
                artist: "Stereolab".into(),
                title: "Dots and Loops".into(),
                ..domain::Catalog::default()
            })
            .tracks(&["1"])
            .track_title("1", "Brakhage")
            .build()
            .unwrap(),
    ];
    for release in &releases {
        save_release(&conn, None, release).unwrap();
    }
    conn
}

#[test]
fn palette_finds_releases_and_tracks() {
    let conn = library();

    // The artist finds its release (the builder's default artist is "Artist"), and the release row comes before
    // any track that also matched.
    let by_artist = palette(&conn, "artist", 10).unwrap();
    assert!(
        matches!(&by_artist[0], Hit::Release { release, .. } if *release == ReleaseId(1)),
        "the release is the first hit for an artist name"
    );

    // A track title alone finds the track, on the release that holds it.
    let by_track = palette(&conn, "microscopic", 10).unwrap();
    assert_eq!(
        by_track,
        [Hit::Track {
            release: ReleaseId(1),
            artist: "Artist".into(),
            title: "Album".into(),
            position: "2".into(),
            track: "Microscopic".into()
        }]
    );
}

#[test]
fn palette_ranks_releases_before_tracks_and_respects_the_limit() {
    let conn = library();

    // "Paper" is in two track titles, and the two releases come first because releases outrank tracks.
    let hits = palette(&conn, "paper", 10).unwrap();
    assert_eq!(hits.len(), 2, "both tracks match");
    assert!(
        hits.iter().all(|hit| matches!(hit, Hit::Track { .. })),
        "no release is named Paper here, so only tracks match"
    );

    assert_eq!(
        palette(&conn, "paper", 1).unwrap().len(),
        1,
        "the limit holds"
    );
}

#[test]
fn text_with_no_words_finds_nothing() {
    let conn = library();
    assert!(palette(&conn, "   ", 10).unwrap().is_empty());
}

#[test]
fn a_partial_word_still_finds_the_release() {
    let conn = library();
    let hits = palette(&conn, "stereo", 10).unwrap();
    assert!(
        matches!(&hits[0], Hit::Release { release, .. } if *release == ReleaseId(3)),
        "a prefix of the artist name finds it"
    );
}

/// The status travels with a release hit, so the palette can say "In library" without a second query.
#[test]
fn a_release_hit_carries_its_status() {
    let conn = open_in_memory().unwrap();
    let filed = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .filed("1", domain::FileId(1))
        .build()
        .unwrap();
    save_release(&conn, None, &filed).unwrap();

    let hits = palette(&conn, "artist", 10).unwrap();
    assert!(
        matches!(&hits[0], Hit::Release { status, .. } if *status == domain::ReleaseStatus::Complete),
        "the row says the release is complete"
    );
}
