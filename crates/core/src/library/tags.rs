//! Tag patches and the port writers implement. **P10's policy is overwrite**: peer tags are unreliable and Discogs is
//! the source of truth, so the patch is what the file should say, not a set of gaps to fill. The old app filled empty
//! fields only; that was the behaviour P10 deliberately changed.
//!
//! Writers sit behind a port so `core` does no file-format work itself; the real writer is `library::mme` (WAV/RIFF) and
//! `library::id3`/`library::vorbis` for the containers that carry their tags in the file header.

use std::fmt::Debug;
use std::path::Path;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TagPatch {
    pub title: Option<String>,
    /// The track's own artist, which is the album artist except on a compilation.
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    /// The Discogs position ("A1", "3"): kept as text because a vinyl position is not a number.
    pub track_number: Option<String>,
    /// The one value `GENRE` receives: the release's first style, or its first genre when it has no styles.
    pub genre: Option<String>,
    /// Every style the release has. Written as repeated `STYLE` values where the container allows repeats.
    pub styles: Vec<String>,
    pub year: Option<u16>,
    /// P10's field list includes these, and they are what makes a file identify itself in Rekordbox.
    pub label: Option<String>,
    pub catalog_number: Option<String>,
}

pub trait TagWriter: Send + Sync + Debug {
    /// Writes `patch` over whatever the file already says (P10). A format that cannot carry a field skips it rather
    /// than failing: a WAV without an ID3 chunk still gets its RIFF INFO.
    fn apply(&self, path: &Path, patch: &TagPatch) -> Result<(), std::io::Error>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoopTagWriter;

impl TagWriter for NoopTagWriter {
    fn apply(&self, _path: &Path, _patch: &TagPatch) -> Result<(), std::io::Error> {
        Ok(())
    }
}

pub type SharedTagWriter = Arc<dyn TagWriter>;

const PLACEHOLDERS: &[&str] = &[
    "unknown",
    "n/a",
    "na",
    "tbd",
    "-",
    "untitled",
    "unknown artist",
    "various",
];

pub fn is_tag_empty(value: Option<&str>) -> bool {
    let Some(value) = value else {
        return true;
    };
    let trimmed = value.trim();
    trimmed.is_empty()
        || PLACEHOLDERS
            .iter()
            .any(|placeholder| placeholder.eq_ignore_ascii_case(trimmed))
}

pub fn genre_label(genres: &[String]) -> Option<String> {
    let parts: Vec<&str> = genres
        .iter()
        .map(String::as_str)
        .filter(|genre| !genre.trim().is_empty())
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("; "))
    }
}

/// What the file should say once it is filed (P10's field list). `catalog` is the release's own metadata.
///
/// `GENRE` gets one style and `STYLE` gets them all: Rekordbox has no multiple-genre support and merges `"A; B"` into a
/// bogus `"A B"`, so the one value it shows must be the most specific one. See `TAG_MODEL.md`.
pub fn patch_for_track(
    artist: &str,
    album: &str,
    catalog: &domain::Catalog,
    position: &str,
    track_title: &str,
) -> TagPatch {
    TagPatch {
        title: Some(track_title.to_owned()),
        // The artist can carry a number the same way a label can: `Solution (4)`.
        artist: Some(without_disambiguation(artist).to_owned()),
        album: Some(album.to_owned()),
        album_artist: Some(without_disambiguation(artist).to_owned()),
        track_number: Some(position.to_owned()),
        genre: primary_genre(catalog),
        styles: catalog
            .styles
            .iter()
            .map(|style| without_disambiguation(style).to_owned())
            .collect(),
        year: catalog.year,
        label: catalog.label.as_deref().map(clean_label_line),
        catalog_number: catalog.catalog_number.clone(),
    }
}

/// A label line is one or more labels joined with `", "`, so each segment is cleaned on its own and a duplicate the
/// cleaning creates is dropped: `"Rush Hour (4), Rush Hour (4)"` is one label.
fn clean_label_line(line: &str) -> String {
    let mut seen: Vec<&str> = Vec::new();
    for part in line.split(", ") {
        let cleaned = without_disambiguation(part);
        if !cleaned.is_empty() && !seen.contains(&cleaned) {
            seen.push(cleaned);
        }
    }
    seen.join(", ")
}

/// The one value `GENRE` receives: the first style Discogs lists, or the first genre when the release has no styles
/// (a sixth of the collection). `None` when it has neither.
fn primary_genre(catalog: &domain::Catalog) -> Option<String> {
    catalog
        .styles
        .iter()
        .chain(&catalog.genres)
        .map(|value| value.trim())
        .find(|value| !value.is_empty())
        .map(str::to_owned)
}

/// Discogs numbers the labels and artists that share a name (`"Rush Hour (4)"`). The number is not part of the name,
/// and it reads as noise in a file tag.
///
/// The parse path strips it on the way in, but rows catalogued before it did keep theirs, and a release fetched
/// later carries whatever the server said. Cleaning here means a row's shape cannot reach a file.
#[must_use]
pub(super) fn without_disambiguation(name: &str) -> &str {
    let trimmed = name.trim();
    let Some(open) = trimmed.rfind(" (") else {
        return trimmed;
    };
    let suffix = &trimmed[open + 2..];
    match suffix.strip_suffix(')') {
        Some(number) if !number.is_empty() && number.bytes().all(|byte| byte.is_ascii_digit()) => {
            trimmed[..open].trim_end()
        }
        Some(_) | None => trimmed,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn catalog(genres: &[&str], styles: &[&str]) -> domain::Catalog {
        domain::Catalog {
            artist: "Solution".into(),
            title: "Fully Interlocking".into(),
            year: Some(1977),
            genres: genres.iter().map(|v| (*v).to_owned()).collect(),
            styles: styles.iter().map(|v| (*v).to_owned()).collect(),
            ..domain::Catalog::default()
        }
    }

    #[test]
    fn genre_is_the_first_style_and_styles_keep_all_of_them() {
        let patch = patch_for_track(
            "Solution",
            "Fully Interlocking",
            &catalog(&["Jazz", "Rock"], &["Fusion", "Jazz-Funk"]),
            "A1",
            "Give Some More",
        );

        assert_eq!(patch.genre.as_deref(), Some("Fusion"));
        assert_eq!(patch.styles, ["Fusion", "Jazz-Funk"]);
    }

    #[test]
    fn a_release_without_styles_falls_back_to_its_first_genre() {
        let patch = patch_for_track(
            "McCoy Tyner",
            "Song For My Lady",
            &catalog(&["Jazz"], &[]),
            "A1",
            "Song For My Lady",
        );

        assert_eq!(patch.genre.as_deref(), Some("Jazz"));
        assert!(patch.styles.is_empty());
    }

    #[test]
    fn a_release_with_neither_gets_no_genre() {
        let patch = patch_for_track("X", "Y", &catalog(&[], &[]), "A1", "Z");

        assert_eq!(patch.genre, None);
        assert!(patch.styles.is_empty());
    }

    #[test]
    fn a_blank_style_falls_through_to_the_next_value() {
        let patch = patch_for_track("X", "Y", &catalog(&["Jazz"], &["  ", "Fusion"]), "A1", "Z");

        assert_eq!(patch.genre.as_deref(), Some("Fusion"));
    }

    #[test]
    fn a_label_disambiguator_never_reaches_the_file() {
        let mut catalog = catalog(&["Jazz"], &["Fusion"]);
        catalog.label = Some("Rush Hour (4)".into());

        let patch = patch_for_track("2000 Black", "Make It Hard", &catalog, "A1", "Make It Hard");

        assert_eq!(patch.label.as_deref(), Some("Rush Hour"));
    }

    #[test]
    fn a_label_line_is_cleaned_segment_by_segment() {
        let mut catalog = catalog(&["Jazz"], &["Fusion"]);
        catalog.label = Some("Rush Hour (4), Rush Hour (4), Big Life".into());

        let patch = patch_for_track("X", "Y", &catalog, "A1", "Z");

        assert_eq!(patch.label.as_deref(), Some("Rush Hour, Big Life"));
    }

    #[test]
    fn an_artist_disambiguator_never_reaches_the_file() {
        let patch = patch_for_track(
            "Solution (4)",
            "Fully Interlocking",
            &catalog(&[], &[]),
            "A1",
            "Z",
        );

        assert_eq!(patch.artist.as_deref(), Some("Solution"));
        assert_eq!(patch.album_artist.as_deref(), Some("Solution"));
    }

    #[test]
    fn a_parenthetical_that_is_part_of_the_name_survives() {
        assert_eq!(
            without_disambiguation("Jazzanova Compost Records (JCR)"),
            "Jazzanova Compost Records (JCR)"
        );
        assert_eq!(without_disambiguation("Sun (Ra)"), "Sun (Ra)");
        assert_eq!(without_disambiguation("Rush Hour (4)"), "Rush Hour");
    }
}
