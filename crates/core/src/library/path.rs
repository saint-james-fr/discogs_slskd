//! Port of today's `library-path.ts`: safe segments, album folders, cleaned remote names, clash suffixes.

use std::collections::HashSet;
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};

use domain::ReleaseId;

const MAX_SEGMENT_LEN: usize = 200;
const CLASH_ID_MAX: usize = 180;

/// Makes a name safe as one folder or file name on macOS, Linux, and Windows.
pub fn safe_path_segment(name: &str) -> String {
    let mut cleaned = String::with_capacity(name.len());
    for ch in name.chars() {
        if is_unsafe_path_char(ch) {
            cleaned.push(' ');
        } else {
            cleaned.push(ch);
        }
    }
    let collapsed = collapse_whitespace(&cleaned);
    let trimmed = trim_trailing_dots_and_spaces(&collapsed);
    if trimmed.is_empty() {
        return "Unknown".into();
    }
    trimmed.chars().take(MAX_SEGMENT_LEN).collect()
}

const fn is_unsafe_path_char(ch: char) -> bool {
    matches!(ch, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') || (ch as u32) <= 0x1F
}

fn collapse_whitespace(text: &str) -> String {
    let mut out = String::new();
    let mut space_pending = false;
    for ch in text.chars() {
        if ch.is_whitespace() {
            space_pending = true;
        } else {
            if space_pending && !out.is_empty() {
                out.push(' ');
            }
            space_pending = false;
            out.push(ch);
        }
    }
    out
}

fn trim_trailing_dots_and_spaces(text: &str) -> String {
    text.trim_end_matches([' ', '.']).to_owned()
}

/// Flat layout: `library_dir/Artist - Title`, with `[release_id]` only when another release owns the name.
pub fn pick_album_folder<S: BuildHasher>(
    library_dir: &Path,
    artist: &str,
    title: &str,
    release_id: ReleaseId,
    own_folder: Option<&Path>,
    claimed_by_others: &HashSet<PathBuf, S>,
) -> PathBuf {
    if let Some(own) = own_folder {
        return own.to_path_buf();
    }
    let base = safe_path_segment(&format!("{artist} - {title}"));
    let plain = library_dir.join(&base);
    if !claimed_by_others.contains(&plain) {
        return plain;
    }
    let suffix = release_id.0.to_string();
    let trimmed = base.chars().take(CLASH_ID_MAX).collect::<String>();
    library_dir.join(format!("{trimmed} [{suffix}]"))
}

fn file_stem_and_extension(file_name: &str) -> (String, String) {
    match file_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem.to_owned(), format!(".{ext}")),
        _ => (file_name.to_owned(), String::new()),
    }
}

/// Peers leave site tags and copy markers in names; strip them on the way into the library.
pub fn clean_file_name(file_name: &str) -> String {
    if file_name.starts_with('.') {
        return file_name.to_owned();
    }
    let (stem, extension) = file_stem_and_extension(file_name);
    let mut cleaned = stem;
    cleaned = strip_site_tags(&cleaned);
    cleaned = strip_copy_suffix(&cleaned);
    cleaned = cleaned.replace('_', " ");
    cleaned = collapse_whitespace(&cleaned);
    cleaned = cleaned
        .trim_start_matches([' ', '_'])
        .trim_end_matches([' ', '_'])
        .to_owned();
    if cleaned.is_empty() {
        file_name.to_owned()
    } else {
        format!("{cleaned}{extension}")
    }
}

fn strip_site_tags(text: &str) -> String {
    let mut result = text.to_owned();
    loop {
        let lower = result.to_ascii_lowercase();
        let Some(idx) = lower.find("www.") else {
            break;
        };
        let mut start = idx;
        while start > 0 && matches!(result.as_bytes()[start - 1], b' ' | b'.' | b'_' | b'-') {
            start -= 1;
        }
        let mut end = idx + 4;
        let bytes = result.as_bytes();
        while end < bytes.len() && bytes[end] != b' ' && bytes[end] != b'\\' && bytes[end] != b'/' {
            end += 1;
        }
        result.replace_range(start..end, "");
    }
    result
}

fn strip_copy_suffix(text: &str) -> String {
    let trimmed = text.trim_end();
    if let Some(open) = trimmed.rfind(" (") {
        let suffix = &trimmed[open + 2..];
        if suffix.ends_with(')')
            && suffix[..suffix.len() - 1]
                .chars()
                .all(|ch| ch.is_ascii_digit())
        {
            return trimmed[..open].to_owned();
        }
    }
    trimmed.to_owned()
}

/// P10: `Title.ext` from the Discogs track title, extension from the remote file.
pub fn library_track_file_name(track_title: &str, remote_path: &str) -> String {
    let base = remote_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(remote_path);
    let extension = Path::new(base)
        .extension()
        .and_then(|ext| ext.to_str())
        .filter(|ext| !ext.is_empty())
        .map(|ext| format!(".{ext}"))
        .unwrap_or_default();
    format!("{}{extension}", safe_path_segment(track_title))
}

/// Adds ` (2)`, ` (3)`, … before the extension when `exists` says the name is taken.
pub fn unique_file_name(folder: &Path, file_name: &str, exists: impl Fn(&Path) -> bool) -> PathBuf {
    let (stem, extension) = file_stem_and_extension(file_name);
    let mut candidate = folder.join(file_name);
    let mut counter = 2_u32;
    while exists(&candidate) {
        candidate = folder.join(format!("{stem} ({counter}){extension}"));
        counter += 1;
    }
    candidate
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn safe_segment_matches_legacy_cases() {
        assert_eq!(
            safe_path_segment("AC/DC: Back in Black?"),
            "AC DC Back in Black"
        );
        assert_eq!(safe_path_segment("  Title.  "), "Title");
        assert_eq!(safe_path_segment("..."), "Unknown");
    }
}
