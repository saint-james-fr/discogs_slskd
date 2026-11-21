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
        artist: Some(artist.to_owned()),
        album: Some(album.to_owned()),
        album_artist: Some(artist.to_owned()),
        track_number: Some(position.to_owned()),
        genre: primary_genre(catalog),
        styles: catalog.styles.clone(),
        year: catalog.year,
        label: catalog.label.clone(),
        catalog_number: catalog.catalog_number.clone(),
    }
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
}
