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

/// Folds a name for comparison: no accents, lowercase, letters and digits only, single spaces.
///
/// The port of `normalizeForMatch` in `src/import/normalize.ts`, which the legacy app used to pair file names with
/// Discogs titles. Without it `São Paulo` never matches `Sao Paulo`, which is most of a Brazilian or French collection.
///
/// Accents are folded by table rather than by a Unicode crate: Latin-1 and Latin Extended-A cover the names in a music
/// library, and one `match` beats a new dependency for a comparison helper.
#[must_use]
pub fn fold_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    for ch in text.chars() {
        let folded = fold_char(ch);
        if folded.is_alphanumeric() {
            if space && !out.is_empty() {
                out.push(' ');
            }
            space = false;
            out.extend(folded.to_lowercase());
        } else {
            space = true;
        }
    }
    out
}

/// The unaccented form of one character. Anything not listed is returned unchanged.
fn fold_char(ch: char) -> char {
    // Case is folded later by `to_lowercase`, so only the lowercase letters appear here.
    match ch.to_ascii_lowercase() {
        'a' => ch,
        c => match c {
            'à' | 'á' | 'â' | 'ã' | 'ä' | 'å' | 'ā' | 'ă' | 'ą' | 'æ' => 'a',
            'ç' | 'ć' | 'č' | 'ĉ' | 'ċ' => 'c',
            'ď' | 'đ' => 'd',
            'è' | 'é' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' => 'e',
            'ĝ' | 'ğ' | 'ġ' | 'ģ' => 'g',
            'ĥ' | 'ħ' => 'h',
            'ì' | 'í' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' => 'i',
            'ĵ' => 'j',
            'ķ' => 'k',
            'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' => 'l',
            'ñ' | 'ń' | 'ņ' | 'ň' | 'ŉ' => 'n',
            'ò' | 'ó' | 'ô' | 'õ' | 'ö' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'ơ' | 'œ' => 'o',
            'ŕ' | 'ŗ' | 'ř' => 'r',
            'ś' | 'ŝ' | 'ş' | 'š' | 'ș' | 'ß' => 's',
            'ţ' | 'ť' | 'ŧ' | 'ț' => 't',
            'ù' | 'ú' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'ư' => 'u',
            'ŵ' => 'w',
            'ý' | 'ÿ' | 'ŷ' => 'y',
            'ź' | 'ż' | 'ž' => 'z',
            other => other,
        },
    }
}

/// The key a file name is compared by: its number and extension off, then folded.
///
/// The port of `fileKeyOf` in `src/discogs/tracklist-repair.ts`. A note after the title is kept — two mixes of one
/// track differ only by it, and it is the only thing telling them apart.
#[must_use]
pub fn file_key(name: &str) -> String {
    let stem = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.contains(' ') => stem,
        _ => name,
    };
    // A leading position: `01`, `1.`, `1-06`, `A1`, `AA2` — an optional side letter, digits, then separators. One or
    // more of these in a row, because a name can carry both a disc and a track number.
    let mut rest = stem.trim();
    loop {
        let after_side = {
            let letters = rest.chars().take_while(char::is_ascii_alphabetic).count();
            if letters > 0
                && letters <= 2
                && rest
                    .chars()
                    .nth(letters)
                    .is_some_and(|c| c.is_ascii_digit())
            {
                &rest[letters..]
            } else {
                rest
            }
        };
        let next = after_side
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .trim_start_matches([' ', '-', '.', '_', ')']);
        if next.len() == rest.len() {
            break;
        }
        rest = next;
    }
    fold_text(rest)
}

/// The side a position belongs to, its run-out number ignored: `A1` and `A2` both give `A`.
///
/// Two pressings of one record have the same sides with the same number of tracks on each. That is the shape a
/// comparison uses, because exact positions differ between editions (`1`–`21` here, `A`–`D` there).
#[must_use]
pub fn side_of(position: &str) -> Option<String> {
    let trimmed = position.trim();
    let letters: String = trimmed
        .chars()
        .take_while(char::is_ascii_alphabetic)
        .collect();
    let rest = &trimmed[letters.len()..];
    if letters.is_empty()
        || letters.len() > 2
        || !rest.chars().all(|c| c.is_ascii_digit() || c == ' ')
    {
        return None;
    }
    Some(letters.to_uppercase())
}

/// How many tracks each side holds, or `None` when a position has no side at all (a digital-only release).
#[must_use]
pub fn side_counts(
    positions: impl IntoIterator<Item = String>,
) -> Option<std::collections::BTreeMap<String, usize>> {
    let mut counts: std::collections::BTreeMap<String, usize> = std::collections::BTreeMap::new();
    for position in positions {
        let side = side_of(&position)?;
        *counts.entry(side).or_insert(0) += 1;
    }
    (!counts.is_empty()).then_some(counts)
}

/// Whether two tracklists are two pressings of one record: same number of tracks, same sides, same count per side.
///
/// The port of `sameSidesAs` in `src/discogs/tracklist-repair.ts`. Titles are not compared — borrowing them is the
/// whole point, and an edition with only numbers would never match.
#[must_use]
pub fn same_sides_as(target: &[String], other: &[String]) -> bool {
    if target.is_empty() || target.len() != other.len() {
        return false;
    }
    let (Some(a), Some(b)) = (side_counts(target.to_vec()), side_counts(other.to_vec())) else {
        return false;
    };
    a == b
}

/// The candidate's titles reordered to match the folder's files, or `None` when they name different tracks.
///
/// The port of `orderedToFiles`. A record is filed in playing order while Discogs lists the sides one after another,
/// so both directions are tried and the files decide which one it is.
#[must_use]
pub fn ordered_to_files(
    candidate: &[domain::FetchedTrack],
    keys: &[String],
) -> Option<Vec<String>> {
    let titles: Vec<String> = candidate.iter().map(|t| t.title.clone()).collect();
    let forward: Vec<String> = candidate
        .iter()
        .map(|t| file_key_of_title(&t.title))
        .collect();
    if forward == keys {
        return Some(titles);
    }
    let mut reversed = forward;
    reversed.reverse();
    let mut reversed_titles = titles;
    reversed_titles.reverse();
    (reversed == keys).then_some(reversed_titles)
}

/// A Discogs title's key, folded, with a leading number taken off as a file name would have.
#[must_use]
pub fn file_key_of_title(title: &str) -> String {
    let mut rest = title.trim();
    loop {
        let next = rest
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .trim_start_matches([' ', '-', '.', '_', ')']);
        if next.len() == rest.len() {
            break;
        }
        rest = next;
    }
    fold_text(rest)
}

/// How many files or titles one pressing may leave unpaired. A folder missing one track is a real case; two misses
/// is another edition, and borrowing its titles would put them on the wrong tracks. Small releases are held to none.
const ALIGN_TOLERANCE: usize = 1;

fn allowed_gap(len: usize) -> usize {
    if len >= 4 { ALIGN_TOLERANCE } else { 0 }
}

/// Whether a folded file name and a folded Discogs title name the same track.
///
/// Equal, or one carries the other as a whole word at its start or its end. These files repeat the artist
/// (`CD01 01. Landslide - Hear My People`) or the album, so the title is the tail of the name; sometimes the file
/// drops a mix note, so the name is the head of the title. A short title is safe here — `fez` only matches a name
/// that ends with the word, not every name containing the letters.
fn names_the_same(file: &str, title: &str) -> bool {
    if file.is_empty() || title.is_empty() {
        return false;
    }
    file == title || ends_with_phrase(file, title) || starts_with_phrase(title, file)
}

fn ends_with_phrase(long: &str, short: &str) -> bool {
    long.len() > short.len()
        && long.ends_with(short)
        && long[..long.len() - short.len()].ends_with(' ')
}

fn starts_with_phrase(long: &str, short: &str) -> bool {
    long.len() > short.len() && long.starts_with(short) && long[short.len()..].starts_with(' ')
}

/// Pairs each file, in its filed order, with the Discogs title that names it. `None` when this tracklist does not
/// describe this folder.
///
/// The legacy compared the whole tracklist to the whole folder as one exact sequence. This library's file names
/// carry more than the title, so a key may carry another as a whole phrase, and a longest common subsequence keeps
/// the filed order. One file and one title may go unpaired (see [`ALIGN_TOLERANCE`]); every other pair is exact
/// evidence and the rest stay `None`, so a title is never invented for a track nothing named.
#[must_use]
pub fn align_titles(titles: &[String], files: &[String]) -> Option<Vec<Option<usize>>> {
    let (n, m) = (files.len(), titles.len());
    if n == 0 || m == 0 {
        return None;
    }
    let mut dp = vec![vec![0usize; m + 1]; n + 1];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            dp[i][j] = if names_the_same(&files[i], &titles[j]) {
                dp[i + 1][j + 1] + 1
            } else {
                dp[i + 1][j].max(dp[i][j + 1])
            };
        }
    }
    let matched = dp[0][0];
    if matched < n - allowed_gap(n) || matched < m - allowed_gap(m) {
        return None;
    }
    let mut aligned = vec![None; n];
    let (mut i, mut j) = (0, 0);
    while i < n && j < m {
        if names_the_same(&files[i], &titles[j]) && dp[i][j] == dp[i + 1][j + 1] + 1 {
            aligned[i] = Some(j);
            i += 1;
            j += 1;
        } else if dp[i + 1][j] >= dp[i][j + 1] {
            i += 1;
        } else {
            j += 1;
        }
    }
    Some(aligned)
}

/// [`align_titles`] in the Discogs order and in its reverse, because a record is filed in playing order while
/// Discogs lists the sides one after another. The reverse is mapped back, so indices always point into `titles`.
#[must_use]
pub fn align_titles_either_way(titles: &[String], files: &[String]) -> Option<Vec<Option<usize>>> {
    if let Some(aligned) = align_titles(titles, files) {
        return Some(aligned);
    }
    let reversed: Vec<String> = titles.iter().rev().cloned().collect();
    align_titles(&reversed, files).map(|aligned| {
        aligned
            .into_iter()
            .map(|index| index.map(|index| titles.len() - 1 - index))
            .collect()
    })
}

/// Whether a Discogs title is supported by a file's name: the file's key names the title, one carrying the other as
/// a whole phrase. The check a model's answer has to pass before anything is written — a proposal may only say what
/// the name already says, and a matching duration is the only other evidence.
#[must_use]
pub fn title_names_file(title: &str, file_name: &str) -> bool {
    names_the_same(&file_key(file_name), &file_key_of_title(title))
}

/// Pairs files with the titles that name them, one at a time, when the whole folder cannot be aligned.
///
/// A pairing is kept only when it is unique on both sides: one title names this file and no other file, and no
/// other title names it. A release with only some tracks filed has no sequence to align, but each file it does hold
/// can still be named by exactly one title — and when two files both fit one title (a bonus copy, a reprise) it is
/// refused rather than guessed.
#[must_use]
pub fn match_titles_by_name(titles: &[String], files: &[String]) -> Vec<Option<usize>> {
    let candidates: Vec<Vec<usize>> = files
        .iter()
        .map(|file| {
            titles
                .iter()
                .enumerate()
                .filter(|(_, title)| names_the_same(file, title))
                .map(|(index, _)| index)
                .collect()
        })
        .collect();
    (0..files.len())
        .map(|index| match candidates[index].as_slice() {
            [only] => {
                let claimed_elsewhere = candidates
                    .iter()
                    .enumerate()
                    .any(|(other, list)| other != index && list.contains(only));
                (!claimed_elsewhere).then_some(*only)
            }
            _ => None,
        })
        .collect()
}

/// A track title is really a filename, left in the database by an import that took the name for the song.
///
/// Measured on this library: 2,294 of 19,508 titles are in this state, across 437 releases. This is **not** the
/// authority on whether a title is right — only Discogs is. It exists to decide which releases are worth a request.
///
/// The shapes are narrow on purpose, because a legitimate title can contain a hyphen ("Stay - Go", "Part 1 - Part 2")
/// and calling one a filename would send it to Discogs for no reason:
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
