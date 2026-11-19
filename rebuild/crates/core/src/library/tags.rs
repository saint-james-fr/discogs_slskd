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
    pub genre: Option<String>,
    pub styles: Option<String>,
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
        genre: genre_label(&catalog.genres),
        styles: genre_label(&catalog.styles),
        year: catalog.year,
        label: catalog.label.clone(),
        catalog_number: catalog.catalog_number.clone(),
    }
}
