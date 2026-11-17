//! What a search asks Soulseek for, and in which order the variants are tried.

use super::text::{fold, normalize_for_match, starts_with_ignoring_case, without_discogs_numbers};

const VARIOUS: &str = "various";

/// Every spelling of the artist a folder may carry: the whole credit line, its first artist, either without
/// "The". The first entry is the whole line. Never empty: an artist with no letters gives `[""]`.
pub fn artist_variants(artist: &str) -> Vec<String> {
    let numbered = without_discogs_numbers(artist);
    let whole = normalize_for_match(&numbered);
    let first = normalize_for_match(before_first_collaborator(&numbered));
    let phrases: Vec<String> = [whole, first]
        .into_iter()
        .filter(|p| !p.is_empty())
        .collect();
    // "The Buggles" is filed as "Buggles" by half the world.
    let without_the = phrases
        .iter()
        .map(|phrase| phrase.strip_prefix("the ").unwrap_or(phrase).to_owned())
        .filter(|phrase| !phrase.is_empty());
    let variants = unique(phrases.iter().cloned().chain(without_the));
    if variants.is_empty() {
        vec![String::new()]
    } else {
        variants
    }
}

/// Every spelling of the title a folder or file may carry: each side of "A / B" on its own, then both.
pub fn title_variants(title: &str) -> Vec<String> {
    let phrases = title_phrases(title);
    if phrases.is_empty() {
        return vec![normalize_for_match(title)];
    }
    let both = phrases.join(" ");
    unique(phrases.into_iter().chain([both]))
}

/// The full query: artist and title, or the title alone for a "Various" compilation.
pub fn search_text(artist: &str, title: &str) -> String {
    let artist = normalize_for_match(&without_discogs_numbers(artist));
    let title = normalize_for_match(title);
    if artist == VARIOUS {
        title
    } else {
        format!("{artist} {title}").trim().to_owned()
    }
}

/// The words to send, longest first. Every extra word narrows the answers, so the second entry (the first artist
/// and the A side) is only tried when the full name got nothing.
pub fn search_text_variants(artist: &str, title: &str) -> Vec<String> {
    let full = search_text(artist, title);
    let short_artist = if normalize_for_match(artist) == VARIOUS {
        String::new()
    } else {
        artist_variants(artist).pop().unwrap_or_default()
    };
    let short_title = title_phrases(title)
        .into_iter()
        .next()
        .unwrap_or_else(|| normalize_for_match(title));
    let trimmed = format!("{short_artist} {short_title}").trim().to_owned();
    if trimmed.is_empty() || trimmed == full {
        vec![full]
    } else {
        vec![full, trimmed]
    }
}

/// The queries a release search tries in order: the remembered one first (S8), then the variants.
pub fn release_queries(artist: &str, title: &str, remembered: Option<&str>) -> Vec<String> {
    ladder(remembered, search_text_variants(artist, title))
}

/// The queries a track search tries in order: the remembered one first (S8), then artist and track title.
pub fn track_queries(artist: &str, track_title: &str, remembered: Option<&str>) -> Vec<String> {
    ladder(remembered, vec![search_text(artist, track_title)])
}

/// "Artist - Title", the shape most people type. No separator means no artist.
pub fn split_artist_title(text: &str) -> (&str, &str) {
    let text = text.trim();
    for (at, dash) in text.char_indices() {
        if !matches!(dash, '-' | '\u{2013}' | '\u{2014}') {
            continue;
        }
        let before = &text[..at];
        let after = &text[at + dash.len_utf8()..];
        let artist = before.trim_end();
        let title = after.trim_start();
        let spaced =
            before.ends_with(char::is_whitespace) && after.starts_with(char::is_whitespace);
        if spaced && !artist.is_empty() && !title.is_empty() {
            return (artist, title.trim_end());
        }
    }
    ("", text)
}

/// What a typed query is checked against: the typed words, split into artist and title. No catalog number.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Basis {
    pub artist: String,
    pub title: String,
    pub catalog_number: String,
}

impl Basis {
    pub fn typed(query: &str) -> Self {
        let (artist, title) = split_artist_title(query);
        Self {
            artist: fold(artist),
            title: if title.is_empty() {
                query.trim().to_owned()
            } else {
                title.to_owned()
            },
            catalog_number: String::new(),
        }
    }
}

fn ladder(remembered: Option<&str>, variants: Vec<String>) -> Vec<String> {
    let remembered = remembered.map(str::trim).filter(|query| !query.is_empty());
    unique(remembered.map(str::to_owned).into_iter().chain(variants))
}

/// The sides of "Patinete / Sus 4 Jam", normalized. The A side is what people file the record under.
fn title_phrases(title: &str) -> Vec<String> {
    title
        .split('/')
        .map(normalize_for_match)
        .filter(|part| !part.is_empty())
        .collect()
}

/// The credit line up to its first collaborator: Discogs joins artists with "&", ",", "=", ";", "+", "feat.",
/// "featuring" and "with".
fn before_first_collaborator(artist: &str) -> &str {
    let bytes = artist.as_bytes();
    let mut at = 0;
    while at < bytes.len() {
        let byte = bytes[at];
        if matches!(byte, b',' | b'&' | b'=' | b';' | b'+') {
            return &artist[..at];
        }
        if is_word_byte(byte) {
            let start = at;
            while at < bytes.len() && is_word_byte(bytes[at]) {
                at += 1;
            }
            let word = &artist[start..at];
            let joins = ["feat", "featuring", "with"]
                .iter()
                .any(|joiner| starts_with_ignoring_case(word, joiner) == Some(""));
            if joins && (start == 0 || !is_word_byte(bytes[start - 1])) {
                return &artist[..start];
            }
            continue;
        }
        at += 1;
    }
    artist
}

/// A word character as a JavaScript `\b` sees it, so names split where they always have.
fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

fn unique(items: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = Vec::new();
    for item in items {
        if !seen.contains(&item) {
            seen.push(item);
        }
    }
    seen
}
