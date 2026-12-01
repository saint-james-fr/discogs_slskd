//! Search text functions over arbitrary input: they never panic, and folding is stable.
#![cfg(test)]

use domain::search::{
    Basis, MatchRules, artist_variants, cover_tracklist, fold, library_stem, loose_track_key,
    match_folder, normalize_for_match, release_queries, split_artist_title, strip_discogs_suffix,
    title_variants, track_key, without_discogs_numbers,
};
use proptest::prelude::*;

/// Names as peers and Discogs write them: accents, other scripts, separators, brackets, digits.
fn name() -> impl Strategy<Value = String> {
    prop::collection::vec(
        prop_oneof![
            "[a-zA-Z0-9 ]",
            Just("é".to_owned()),
            Just("日本".to_owned()),
            Just("ß".to_owned()),
            Just(" (2)".to_owned()),
            Just(" feat. ".to_owned()),
            Just(" & ".to_owned()),
            Just(" / ".to_owned()),
            Just(" - ".to_owned()),
            Just("\\".to_owned()),
            Just(".flac".to_owned()),
            Just("[Mono]".to_owned()),
            Just("A1 ".to_owned()),
            any::<char>().prop_map(String::from),
        ],
        0..12,
    )
    .prop_map(|parts| parts.concat())
}

proptest! {
    #[test]
    fn folding_is_stable(text in name()) {
        let folded = fold(&text);
        prop_assert_eq!(fold(&folded), folded.clone());
        prop_assert!(!folded.starts_with(' ') && !folded.ends_with(' ') && !folded.contains("  "));
        prop_assert_eq!(normalize_for_match(&folded), normalize_for_match(&normalize_for_match(&folded)));
    }

    #[test]
    fn nothing_panics(artist in name(), title in name(), path in name(), other in name()) {
        strip_discogs_suffix(&artist);
        without_discogs_numbers(&artist);
        artist_variants(&artist);
        title_variants(&title);
        release_queries(&artist, &title, Some(&other));
        split_artist_title(&title);
        track_key(&path, Some(&artist));
        loose_track_key(&path, Some(&artist));
        library_stem(&path, Some(&artist));
        let basis = Basis { artist: artist.clone(), title: title.clone(), catalog_number: other.clone() };
        match_folder(&fold(&path), &fold(&other), &basis, MatchRules::default());
        let covered = cover_tracklist(&[&title, &other], &[&path, &artist]);
        prop_assert_eq!(covered.len(), 2);
    }
}
