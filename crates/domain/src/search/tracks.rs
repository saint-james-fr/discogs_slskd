//! Which track a file is: keys for recognizing the same track across peers, and the files a folder holds
//! mapped onto the tracklist (coverage).

use super::folders::base_name;
use super::text::{fold, normalize_for_match};

/// A peer note after the title ("Title (Live)", "Title 1995 remaster") is at most this many words; a longer
/// tail is the next track, as when the album title sits in front of every file name.
const MAX_NOTE_WORDS: usize = 2;

/// The track a file is: its name without folder, track number, extension, and the artist when the name starts
/// with it. Transfers, failover and the mixed-source plan all identify a track this way.
pub fn track_key(path: &str, artist: Option<&str>) -> String {
    let track = file_key(path);
    let artist = artist.map(normalize_for_match).unwrap_or_default();
    if !artist.is_empty()
        && let Some(rest) = track.strip_prefix(&format!("{artist} "))
    {
        return rest.to_owned();
    }
    track
}

/// [`track_key`] without a leading disc or track number left over ("01-01 Title" against "01 - Title").
pub fn loose_track_key(path: &str, artist: Option<&str>) -> String {
    let key = track_key(path, artist);
    match strip_leading_number_word(&key) {
        Some(rest) if !rest.is_empty() => rest.to_owned(),
        _ => key,
    }
}

/// The library name of a file, for recognizing one already on disk for the same track. Every position notation
/// goes: digital ("1 Pure Love", "01 - Pure Love"), vinyl ("A1 - Pure Love"), disc and track ("1-03 Trinidad
/// Rock"); then trailing counters a copy leaves ("Pure Love (2)").
pub fn library_stem(path: &str, artist: Option<&str>) -> String {
    let key = track_key(path, artist);
    let without_digits = strip_short_number_word(&key).unwrap_or(&key);
    let without_position = strip_side_track(without_digits);
    let stem = if without_position.is_empty() {
        key.as_str()
    } else {
        without_position
    };
    without_trailing_counters(stem)
}

/// Whether a file is the same recording: a long shared run of the title, and the length within five seconds.
///
/// This is deliberately a heuristic, not equality: a file may add a short note ("Live", "Remix") without becoming a
/// different track, while "Feel It" is not "Feel". The shared run is measured against the longer of the two names, so
/// the title itself, so an artist or album prefix does not disqualify a correct file. Duration is checked when both
/// sides know it; a missing length falls back to the title run, which is the only evidence there is.
pub fn verified_match(
    path: &str,
    title: &str,
    artist: Option<&str>,
    file_length_secs: Option<u32>,
    track_duration: Option<std::time::Duration>,
) -> bool {
    let key = track_key(path, artist);
    let title = title_key(title, artist);
    if title.is_empty() || key.is_empty() {
        return false;
    }
    // A title can begin with a number ("2 A.M.", "8_OP", "7 Ways (Vocal)"): the file key strips a leading track
    // number, so the stripped key loses the title's first word. Fall back to the file name with its number kept.
    let title_ok = title_matches(&key, &title)
        || title_matches(&unstriped_track_key(path, artist), &title)
        // A file may omit a prefix of the title ("Direct mix one" for "Directions (Direct Mix One)"): the shared
        // run is the whole file key, so the length rule above rejects it. Accept a whole-word suffix of the title
        // when the file key is long enough that it cannot be a bare word ("love" for "sweet love" still fails).
        || key_is_title_suffix(&key, &title);
    let duration_ok = match (file_length_secs, track_duration) {
        (Some(file), Some(track)) => {
            let track = i64::try_from(track.as_secs()).unwrap_or(i64::MAX);
            (i64::from(file) - track).abs() <= 5
        }
        // No duration on one side: the title run is the only evidence the match can offer.
        _ => true,
    };
    title_ok && duration_ok
}

/// Whether `key` shares at least 90 % of `title`, the run the matcher trusts.
fn title_matches(key: &str, title: &str) -> bool {
    if key.is_empty() || title.is_empty() {
        return false;
    }
    longest_common_substring(key, title).saturating_mul(100)
        >= title.chars().count().saturating_mul(90)
}

/// Whether `key` is a whole-word suffix of `title` and long enough to be a title rather than one word.
fn key_is_title_suffix(key: &str, title: &str) -> bool {
    let key_len = key.chars().count();
    key_len >= 8
        && title.chars().count() > key_len
        && title.ends_with(key)
        && title.as_bytes()[title.len() - key.len() - 1] == b' '
}

/// The file name without folder, extension and artist, but **keeping** a leading track number: the comparison for a
/// title that starts with that number itself.
fn unstriped_track_key(path: &str, artist: Option<&str>) -> String {
    let name = base_name(path);
    let stem = match name.rsplit_once('.') {
        Some((stem, extension)) if !extension.is_empty() => stem,
        _ => name,
    };
    let key = normalize_for_match(stem);
    let artist = artist.map(normalize_for_match).unwrap_or_default();
    if !artist.is_empty()
        && let Some(rest) = key.strip_prefix(&format!("{artist} "))
    {
        return rest.to_owned();
    }
    key
}

/// A title folded the way [`track_key`] folds a file name: the artist credit in front of it is dropped too, so a
/// picked folder whose titles repeat the artist compares equal to its own files. A title that *is* the credit
/// ("Daft Punk" on a Daft Punk record) keeps its words rather than becoming empty.
fn title_key(title: &str, artist: Option<&str>) -> String {
    let title = normalize_for_match(title);
    let artist = artist.map(normalize_for_match).unwrap_or_default();
    if !artist.is_empty()
        && let Some(rest) = title.strip_prefix(&format!("{artist} "))
        && !rest.is_empty()
    {
        return rest.to_owned();
    }
    title
}

/// The longest run of characters that appears in both strings, in order and contiguous.
fn longest_common_substring(left: &str, right: &str) -> usize {
    let right: Vec<char> = right.chars().collect();
    let mut previous = vec![0_usize; right.len() + 1];
    let mut best = 0;
    for character in left.chars() {
        let mut current = vec![0_usize; right.len() + 1];
        for (index, other) in right.iter().enumerate() {
            if character == *other {
                current[index + 1] = previous[index] + 1;
                best = best.max(current[index + 1]);
            }
        }
        previous = current;
    }
    best
}

/// For each track title, the index of the file that holds it, if any. A file is the track when the title ends
/// its name, or is followed by a short note. Each file serves one track, and longer titles choose first, so
/// "One Love" is not also "Rose in the Dark" because the album name sits in front of every file.
pub fn cover_tracklist(titles: &[&str], paths: &[&str]) -> Vec<Option<usize>> {
    let file_keys: Vec<String> = paths.iter().map(|path| file_key(path)).collect();
    let lengths: Vec<usize> = file_keys.iter().map(|key| key.chars().count()).collect();
    let keys: Vec<String> = file_keys.iter().map(|key| relaxed(key)).collect();
    let raw_title_keys: Vec<Vec<String>> = titles.iter().map(|title| title_keys(title)).collect();
    let longest_title: Vec<Option<usize>> = raw_title_keys
        .iter()
        .map(|keys| keys.iter().map(|key| key.chars().count()).max())
        .collect();
    let title_keys: Vec<Vec<String>> = raw_title_keys
        .iter()
        .map(|keys| keys.iter().map(|key| relaxed(key)).collect())
        .collect();
    let mut chosen: Vec<Option<usize>> = vec![None; titles.len()];
    let mut used = vec![false; paths.len()];

    for max_note in [0, MAX_NOTE_WORDS] {
        let mut order: Vec<usize> = (0..titles.len())
            .filter(|&index| chosen[index].is_none() && !title_keys[index].is_empty())
            .collect();
        order.sort_by_key(|&index| (std::cmp::Reverse(longest_title[index]), index));
        for index in order {
            let mut best: Option<usize> = None;
            for (file, key) in keys.iter().enumerate() {
                if used[file] {
                    continue;
                }
                let fits = title_keys[index]
                    .iter()
                    .filter_map(|wanted| words_around(key, wanted))
                    // The title must start the name (a note may follow) or end it (an artist or album may lead).
                    // A title that floats in the middle — "if" in "sure be cool if you did" — is another track.
                    .any(|(before, after)| (before == 0 && after <= max_note) || after == 0);
                let shorter = best.is_none_or(|best| lengths[file] < lengths[best]);
                if fits && shorter {
                    best = Some(file);
                }
            }
            if let Some(file) = best {
                used[file] = true;
                chosen[index] = Some(file);
            }
        }
    }
    chosen
}

/// A file's name without folder, extension and leading track number, folded.
///
/// Uses [`fold`], not [`normalize_for_match`]: a path often embeds `Artist feat. X - Title`, and dropping the
/// featured clause would leave only the artist word ("h2o") and falsely pair every remix of the same release.
fn file_key(path: &str) -> String {
    let name = base_name(path);
    let stem = match name.rsplit_once('.') {
        Some((stem, extension)) if !extension.is_empty() => stem,
        _ => name,
    };
    fold(strip_track_number(stem))
}

/// "01 - ", "1. ", "03_": up to three digits, then separators. Four digits are a title ("1999").
fn strip_track_number(stem: &str) -> &str {
    let text = stem.trim_start();
    let digits = text.bytes().take_while(u8::is_ascii_digit).count();
    if digits == 0 || digits > 3 {
        return stem;
    }
    let rest = &text[digits..];
    let is_separator = |c: char| matches!(c, '-' | '.' | ')' | '_') || c.is_whitespace();
    if rest.starts_with(is_separator) {
        rest.trim_start_matches(is_separator)
    } else {
        stem
    }
}

/// A leading "<digits> " word of a folded key, whatever its length.
fn strip_leading_number_word(key: &str) -> Option<&str> {
    let (word, rest) = key.split_once(' ')?;
    (!word.is_empty() && word.bytes().all(|b| b.is_ascii_digit())).then_some(rest)
}

/// A leading word of one to three digits: the track number of "1-03 Trinidad Rock" once the disc is gone.
fn strip_short_number_word(key: &str) -> Option<&str> {
    let (word, rest) = key.split_once(' ')?;
    (1..=3).contains(&word.len()).then_some(())?;
    word.bytes().all(|b| b.is_ascii_digit()).then_some(rest)
}

/// A vinyl side and track ("a1 ", "b12 ") at the start of a folded key.
fn strip_side_track(key: &str) -> &str {
    let bytes = key.as_bytes();
    if !bytes.first().is_some_and(|b| matches!(b, b'a'..=b'd')) {
        return key;
    }
    let digits = bytes[1..]
        .iter()
        .take(2)
        .take_while(|b| b.is_ascii_digit())
        .count();
    if digits == 0 {
        return key;
    }
    key[1 + digits..].trim_start()
}

/// Trailing number words come off one at a time, unless nothing would be left.
fn without_trailing_counters(stem: &str) -> String {
    let mut current = normalize_for_match(stem);
    loop {
        let next = match current.rsplit_once(' ') {
            Some((head, last)) if last.bytes().all(|b| b.is_ascii_digit()) => {
                head.trim().to_owned()
            }
            _ => return current,
        };
        if next.is_empty() || next == current {
            return current;
        }
        current = next;
    }
}

/// A Discogs title's keys: without a trailing reissue note first ("Shine On (Remastered)" finds "Shine On"),
/// then whole, for peers who keep a mix name.
fn title_keys(title: &str) -> Vec<String> {
    let stripped = normalize_for_match(without_trailing_note(title));
    let full = normalize_for_match(title.trim());
    let mut keys = Vec::new();
    for key in [stripped, full] {
        if !key.is_empty() && !keys.contains(&key) {
            keys.push(key);
        }
    }
    keys
}

/// "Title (Remastered)", "Title [Mono]" without the trailing note.
fn without_trailing_note(title: &str) -> &str {
    let trimmed = title.trim_end();
    let Some(inner) = trimmed.strip_suffix([')', ']']) else {
        return title;
    };
    let after_close = inner.rfind([')', ']']).map_or(0, |at| at + 1);
    match inner[after_close..].find(['(', '[']) {
        Some(open) => inner[..after_close + open].trim_end(),
        None => title,
    }
}

/// Discogs typography against peer file names, at match time only.
fn relaxed(key: &str) -> String {
    key.split(' ')
        .map(|word| if word == "jazz" { "jaz" } else { word })
        .collect::<Vec<_>>()
        .join(" ")
}

/// How many words lie before and after `wanted` in `key` when it appears there as whole words; the placement
/// with the fewest words after. `None` when it does not appear.
fn words_around(key: &str, wanted: &str) -> Option<(usize, usize)> {
    if wanted.is_empty() {
        return None;
    }
    let mut best: Option<(usize, usize)> = None;
    let mut from = 0;
    while let Some(found) = key[from..].find(wanted) {
        let at = from + found;
        let end = at + wanted.len();
        let starts_word = at == 0 || key.as_bytes()[at - 1] == b' ';
        let ends_word = end == key.len() || key.as_bytes()[end] == b' ';
        if starts_word && ends_word {
            let words = (
                key[..at].split_whitespace().count(),
                key[end..].split_whitespace().count(),
            );
            best = Some(best.map_or(words, |best| if words.1 < best.1 { words } else { best }));
        }
        from = at
            + key
                .get(at..)
                .and_then(|rest| rest.chars().next())
                .map_or(1, char::len_utf8);
    }
    best
}

#[cfg(test)]
mod verified_tests {
    use std::time::Duration;

    use super::verified_match;

    #[test]
    fn a_shared_title_and_a_close_length_verify() {
        assert!(verified_match(
            "Music\\Artist\\Album\\01 Feel.flac",
            "Feel",
            Some("Artist"),
            Some(200),
            Some(Duration::from_secs(204)),
        ));
    }

    #[test]
    fn a_note_verifies_only_when_the_length_agrees() {
        assert!(verified_match(
            "Music\\Artist\\Album\\01 Feel It.flac",
            "Feel",
            Some("Artist"),
            Some(200),
            Some(Duration::from_secs(200)),
        ));
        assert!(!verified_match(
            "Music\\Artist\\Album\\01 Feel It.flac",
            "Feel",
            Some("Artist"),
            Some(200),
            Some(Duration::from_secs(210)),
        ));
    }

    #[test]
    fn a_length_more_than_five_seconds_apart_does_not_verify() {
        assert!(!verified_match(
            "Music\\Artist\\Album\\01 Feel.flac",
            "Feel",
            Some("Artist"),
            Some(200),
            Some(Duration::from_secs(206)),
        ));
    }

    #[test]
    fn a_title_credited_with_the_artist_still_verifies() {
        // A manual pick with no catalog builds its track titles from the file names, so the title repeats the
        // artist the path also carries. The key drops the artist; the title must be measured the same way.
        assert!(verified_match(
            "Vaporwave\\Le Knight Club\\Le Knight Club - Crydamoure- Waves I\\Le Knight Club - Crydamoure- Waves I - 17 Santa Claus.wav",
            "Le Knight Club - Crydamoure- Waves I - 17 Santa Claus",
            Some("Le Knight Club"),
            Some(220),
            Some(Duration::from_secs(220)),
        ));
    }

    #[test]
    fn a_title_that_starts_with_a_number_verifies() {
        // `file_key` strips a leading track number; here the number is part of the title.
        for (path, title) in [
            ("Music\\Peer\\Album\\2 A.M..flac", "2 A.M."),
            ("Music\\Peer\\Album\\8_OP.flac", "8_OP"),
            ("Music\\Peer\\Album\\7 Ways (Vocal).flac", "7 Ways (Vocal)"),
        ] {
            assert!(
                verified_match(
                    path,
                    title,
                    Some("Peer"),
                    Some(210),
                    Some(Duration::from_secs(210))
                ),
                "{path} should verify against {title:?}"
            );
        }
    }

    #[test]
    fn a_file_that_omits_a_title_prefix_verifies() {
        // The EP name is part of the Discogs title; the file drops it.
        assert!(verified_match(
            "Music\\Peer\\Album\\01 Direct mix one.flac",
            "Directions (Direct Mix One)",
            Some("Blaze"),
            Some(210),
            Some(Duration::from_secs(210)),
        ));
        // One short word is not a title.
        assert!(!verified_match(
            "Music\\Peer\\Album\\01 Love.flac",
            "Sweet Love",
            Some("Artist"),
            Some(210),
            Some(Duration::from_secs(210)),
        ));
    }

    #[test]
    fn a_missing_length_falls_back_to_the_title() {
        assert!(verified_match(
            "Music\\Artist\\Album\\01 Feel.flac",
            "Feel",
            Some("Artist"),
            None,
            Some(Duration::from_secs(200)),
        ));
    }
}

#[cfg(test)]
mod cover_tests {
    use super::cover_tracklist;

    #[test]
    fn a_title_in_the_middle_of_a_longer_name_is_not_that_track() {
        // The reported false positive: "If..." (after the trailing note, just "if") sat two words from the end of a
        // country song's name, and the tail was read as a note.
        let covered = cover_tracklist(
            &["If... (The Tube Edit)"],
            &["Music\\April\\29 - Sure Be Cool If You Did.mp3"],
        );
        assert_eq!(covered, vec![None]);
    }

    #[test]
    fn a_title_with_a_note_or_a_lead_still_matches() {
        assert_eq!(
            cover_tracklist(
                &["If... (The Tube Edit)"],
                &["Music\\April\\04 - If (The Tube Edit).mp3"],
            ),
            vec![Some(0)],
            "the title starts the name, a note follows"
        );
        assert_eq!(
            cover_tracklist(
                &["If... (The Tube Edit)"],
                &["Music\\April\\April - If (The Tube Edit).mp3"],
            ),
            vec![Some(0)],
            "the artist leads, the title ends the name"
        );
    }
}
