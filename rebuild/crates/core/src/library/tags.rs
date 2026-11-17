//! Fill-empty tag patches (port of `tag-patch.ts`). Writers sit behind a port; M6 adds real MME.

use std::fmt::Debug;
use std::path::Path;
use std::sync::Arc;

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct TagPatch {
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub year: Option<u16>,
}

pub trait TagWriter: Send + Sync + Debug {
    fn fill_empty(&self, path: &Path, patch: &TagPatch) -> Result<(), std::io::Error>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct NoopTagWriter;

impl TagWriter for NoopTagWriter {
    fn fill_empty(&self, _path: &Path, _patch: &TagPatch) -> Result<(), std::io::Error> {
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

pub fn patch_for_track(
    artist: &str,
    album: &str,
    genres: &[String],
    year: Option<u16>,
    track_title: &str,
) -> TagPatch {
    TagPatch {
        title: Some(track_title.to_owned()),
        artist: Some(artist.to_owned()),
        album: Some(album.to_owned()),
        album_artist: Some(artist.to_owned()),
        genre: genre_label(genres),
        year,
    }
}
