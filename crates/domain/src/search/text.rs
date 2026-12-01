//! Text folding: how names from Discogs and from peers are made comparable.

use unicode_normalization::UnicodeNormalization;

/// No accents, lowercase, letters and digits only, single spaces. Safe for whole folder paths: no word is dropped.
pub fn fold(text: &str) -> String {
    let mut folded = String::with_capacity(text.len());
    let mut gap = false;
    for character in text.nfkd().filter(|c| !is_combining_accent(*c)) {
        for lower in character.to_lowercase() {
            if lower.is_alphanumeric() {
                if gap && !folded.is_empty() {
                    folded.push(' ');
                }
                gap = false;
                folded.push(lower);
            } else {
                gap = true;
            }
        }
    }
    folded
}

/// [`fold`] for one artist or title: a featured-artist clause ("Domu Feat. Face") is dropped first. Never for a
/// whole path, where "feat" may start a folder name.
pub fn normalize_for_match(text: &str) -> String {
    fold(without_featured_clause(text))
}

/// Discogs appends "(n)" to an artist whose name collides with another's ("Garage (2)"). Only at the end.
pub fn strip_discogs_suffix(artist: &str) -> &str {
    let Some(body) = artist.strip_suffix(')') else {
        return artist.trim();
    };
    match body.rfind('(') {
        Some(open) if is_number(&body[open + 1..]) => body[..open].trim(),
        _ => artist.trim(),
    }
}

/// Every Discogs collision number replaced by a space, wherever it sits ("Carthago (2) = Carthago (2)"). No peer
/// files a record under it.
pub fn without_discogs_numbers(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find('(') {
        let after = &rest[open + 1..];
        match after.find(')') {
            Some(close) if is_number(&after[..close]) => {
                out.push_str(rest[..open].trim_end());
                out.push(' ');
                rest = &after[close + 1..];
            }
            _ => {
                out.push_str(&rest[..=open]);
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// "Artist feat. X", "Artist ft X", "Artist featuring X": everything from the clause on.
fn without_featured_clause(text: &str) -> &str {
    for (at, character) in text.char_indices() {
        if !character.is_whitespace() {
            continue;
        }
        let rest = text[at..].trim_start();
        let opens_clause = ["featuring", "feat", "ft"].iter().any(|word| {
            starts_with_ignoring_case(rest, word).is_some_and(|after| {
                let after = after.strip_prefix('.').unwrap_or(after);
                after.starts_with(char::is_whitespace)
            })
        });
        if opens_clause {
            return &text[..at];
        }
    }
    text
}

pub(super) fn starts_with_ignoring_case<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let head = text.get(..prefix.len())?;
    head.eq_ignore_ascii_case(prefix)
        .then(|| &text[prefix.len()..])
}

fn is_number(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

fn is_combining_accent(character: char) -> bool {
    ('\u{0300}'..='\u{036f}').contains(&character)
}

/// Whether `phrase` appears in `haystack` as whole words. Both are folded.
pub(super) fn has_phrase(haystack: &str, phrase: &str) -> bool {
    !phrase.is_empty() && format!(" {haystack} ").contains(&format!(" {phrase} "))
}
