//! Track titles, and the repair for titles an import took from file names.
//!
//! Measured on this library: 2,294 of 19,508 titles are file names stored as the song, across 437 releases.
//! Renaming a file to one of them writes the junk into the filename, so this lives apart from the tools that use it.

use rusqlite::Connection;

use crate::store::StoreError;

/// What a title repair changed, so the pass can report it rather than doing it silently.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TitleRepair {
    /// Titles rewritten from a clean sibling at the same position.
    pub repaired: u32,
    /// Releases whose polluted titles have no clean sibling and need a real Discogs fetch.
    pub needs_fetch: u32,
}

/// Replaces a polluted title with the clean title stored for the same track on the same release.
///
/// The import wrote file names into titles on 437 releases. A position holds exactly one track, so the clean evidence
/// is not a sibling at the same position — it is the same *release*, where most tracks kept their real title, and the
/// polluted one often still ends with it (`Nubian Mindz - Urban Beats (Remix)` ends with `Urban Beats (Remix)`).
///
/// The repair strips the known prefix shapes off the polluted title rather than guessing at another track's name:
/// the release artist, the release title, and a leading disc/track marker. A title with no recognisable prefix is
/// counted as needing a real Discogs fetch, never invented.
pub fn repair_polluted_titles(conn: &Connection) -> Result<TitleRepair, StoreError> {
    let mut statement = conn.prepare(
        "SELECT t.release_id, t.position, t.title, r.artist, r.title
         FROM tracks t JOIN releases r ON r.id = t.release_id",
    )?;
    let rows: Vec<(i64, String, String, String, String)> = statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?
        .collect::<Result<_, _>>()?;

    let mut repair = TitleRepair::default();
    let mut needing_fetch = std::collections::HashSet::new();
    for (release, position, title, artist, album) in &rows {
        if !title_looks_like_a_filename(title, artist, album) {
            continue;
        }
        let Some(clean) = strip_filename_prefix(title, artist, album) else {
            needing_fetch.insert(*release);
            continue;
        };
        if clean == title.trim() || clean.is_empty() {
            needing_fetch.insert(*release);
            continue;
        }
        conn.execute(
            "UPDATE tracks SET title = ?1 WHERE release_id = ?2 AND position = ?3 AND title = ?4",
            rusqlite::params![clean, release, position, title],
        )?;
        repair.repaired = repair.repaired.saturating_add(1);
    }
    repair.needs_fetch = u32::try_from(needing_fetch.len()).unwrap_or(u32::MAX);
    Ok(repair)
}

/// The title with the filename's decorations removed: a leading disc marker, the release artist, the release title,
/// and a track number. `None` when none of those is present, so nothing is invented.
fn strip_filename_prefix(title: &str, release_artist: &str, release_title: &str) -> Option<String> {
    let mut rest = title.trim().to_owned();
    // `CD01 01. Landslide - Hear My People` → `Landslide - Hear My People`
    rest = strip_disc_and_track_number(&rest);
    // `Nubian Mindz - Urban Beats (Remix)` → `Urban Beats (Remix)`. Only one prefix is removed: after the artist
    // goes, the rest is the title, and stripping the album name too would eat into it.
    for prefix in [release_artist.trim(), release_title.trim()] {
        if prefix.len() < 4 {
            continue;
        }
        if let Some(after) = rest.strip_prefix(prefix) {
            let after = after.trim_start_matches([' ', '-', '_', '.', ':']);
            if !after.is_empty() {
                rest = after.to_owned();
                break;
            }
        }
    }
    // `… 03 03 Complete Worries` → `… Complete Worries`. Before the leading-number strip, because that strip would
    // remove the first copy and leave the second reading as a legitimately numbered title.
    rest = strip_repeated_position(&rest);
    // `black - 01 make it hard` → `make it hard`
    rest = strip_leading_position(&rest);
    let rest = rest.trim().to_owned();
    (!rest.is_empty() && rest != title.trim()).then_some(rest)
}

/// `CD01 01. x` → `x`; `Disc 2 - 03 x` → `x`
fn strip_disc_and_track_number(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let rest = lower
        .strip_prefix("cd")
        .or_else(|| lower.strip_prefix("disc"))
        .map(|rest| &text[text.len() - rest.len()..]);
    let Some(rest) = rest else {
        return text.to_owned();
    };
    rest.trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ' || c == '_' || c == '-')
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == ' ')
        .to_owned()
}

/// `01 make it hard` → `make it hard`
fn strip_leading_position(text: &str) -> String {
    text.trim_start_matches(|c: char| c.is_ascii_digit())
        .trim_start_matches([' ', '-', '.', '_'])
        .to_owned()
}

/// `03 03 Complete Worries` → `Complete Worries`
fn strip_repeated_position(text: &str) -> String {
    let fields: Vec<&str> = text
        .split(|c: char| !c.is_alphanumeric())
        .filter(|f| !f.is_empty())
        .collect();
    if fields.len() >= 2 && fields[0] == fields[1] && fields[0].chars().all(|c| c.is_ascii_digit())
    {
        // drop everything up to and including the second copy of the number
        if let Some(pos) = text.find(fields[1]).and_then(|first| {
            text[first + fields[1].len()..]
                .find(fields[1])
                .map(|second| first + fields[1].len() + second + fields[1].len())
        }) {
            return text[pos..]
                .trim_start_matches([' ', '-', '.', '_'])
                .to_owned();
        }
    }
    text.to_owned()
}

/// Whether a track title is really a filename, left in the database by an import that took the name for the song.
///
/// Measured on this library: 2,294 of 19,508 titles are in this state, across 437 releases. Renaming a file to one of
/// them writes the junk into the filename, so the pass must refuse to use such a title as a name.
///
/// The shapes are narrow on purpose, because a legitimate title can contain a hyphen ("Stay - Go", "Part 1 - Part 2")
/// and overwriting one would be worse than leaving a bad title alone:
///
/// - a disc or track marker before the title: `CD01 01. Landslide - Hear My People`
/// - the release artist repeated, then a separator: `Nubian Mindz - Urban Beats (Original)`
/// - the release title repeated: `IG Culture - Likwid Biskit Presents Anthology- then & now - 03 …`
/// - a track number embedded mid-title: `black - 01 make it hard`
/// - the same number twice: `… - 03 03 Complete Worries`
#[must_use]
pub fn title_looks_like_a_filename(title: &str, release_artist: &str, release_title: &str) -> bool {
    let title = title.trim();
    if title.is_empty() {
        return false;
    }
    // A container extension is never part of a song title.
    let lower = title.to_ascii_lowercase();
    if [".mp3", ".flac", ".wav", ".aif", ".aiff", ".m4a", ".ogg"]
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        return true;
    }
    // `CD01 01. …` — a media marker, then a track number.
    if starts_with_medium_and_number(title) {
        return true;
    }
    let artist = release_artist.trim();
    if !artist.is_empty()
        && let Some(rest) = title.strip_prefix(artist)
        && (rest.starts_with(" - ") || rest.starts_with(" -") && rest.len() > 2)
    {
        return true;
    }
    let release = release_title.trim();
    if release.len() >= 8
        && let Some(pos) = title.find(release)
        && pos > 0
        && title.len() > pos + release.len() + 3
    {
        return true;
    }
    // A number that looks like a track position, surrounded by separators: `black - 01 make it hard`.
    if has_position_in_the_middle(title) {
        return true;
    }
    // The same position twice, which is what a name built from a numbered folder and a numbered file produces.
    if has_a_repeated_position(title) {
        return true;
    }
    false
}

/// `CD01 01. …`, `CD2 03 …`, `Disc 1 - 05 …`
fn starts_with_medium_and_number(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    let after_medium = if let Some(rest) = lower.strip_prefix("cd") {
        rest
    } else if let Some(rest) = lower.strip_prefix("disc") {
        rest
    } else {
        return false;
    };
    let digits =
        after_medium.trim_start_matches(|c: char| c.is_ascii_digit() || c == ' ' || c == '_');
    !digits.is_empty()
        && digits.len() < after_medium.len()
        && digits.starts_with(|c: char| c.is_ascii_digit())
}

/// A two-digit position between separators, with words after it.
fn has_position_in_the_middle(title: &str) -> bool {
    let bytes: Vec<char> = title.chars().collect();
    let mut index = 0;
    while index + 1 < bytes.len() {
        if bytes[index].is_ascii_digit() && bytes[index + 1].is_ascii_digit() {
            let before_ok = index == 0 || matches!(bytes[index - 1], ' ' | '-' | '_' | '.');
            let after = bytes.get(index + 2).copied().unwrap_or(' ');
            let after_ok = matches!(after, ' ' | '-' | '_' | '.');
            let has_words_after = bytes[index + 2..]
                .iter()
                .filter(|c| c.is_alphabetic())
                .count()
                >= 3;
            if before_ok && after_ok && has_words_after && index > 0 {
                return true;
            }
            index += 2;
        } else {
            index += 1;
        }
    }
    false
}

/// `… - 03 03 Complete Worries`: the same number, twice, in a row.
fn has_a_repeated_position(title: &str) -> bool {
    let fields: Vec<&str> = title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|f| !f.is_empty())
        .collect();
    fields.windows(2).any(|pair| {
        pair[0].len() <= 3 && pair[0] == pair[1] && pair[0].chars().all(|c| c.is_ascii_digit())
    })
}
