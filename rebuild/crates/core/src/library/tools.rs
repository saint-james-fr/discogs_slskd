//! The library tools (14.3, P9/P10): find duplicate copies, retag and rename the library from Discogs data, and
//! repoint the library root. Each reads the store first, then changes files through the `LibraryFs` port, so a dry
//! run and a real pass share every decision.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use domain::search::library_stem;
use domain::{FileId, ReleaseId};
use rusqlite::Connection;

use crate::library::{LibraryFs, clean_file_name, library_track_file_name};
use crate::store::StoreError;

/// One filed track, as the tools see it: where it is and what Discogs says it should be called.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FiledTrack {
    pub release: ReleaseId,
    pub file: FileId,
    pub path: PathBuf,
    pub artist: String,
    pub album: String,
    pub title: String,
    pub year: Option<u16>,
    pub genres: Vec<String>,
}

/// Every filed track with a known path, so a tool can work from one query.
pub fn filed_tracks(conn: &Connection) -> Result<Vec<FiledTrack>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT t.release_id, t.filed_file_id, t.filed_path, t.title, r.artist, r.title, r.year, r.genres
         FROM tracks t JOIN releases r ON r.id = t.release_id
         WHERE t.outcome = 'filed' AND t.filed_file_id IS NOT NULL AND t.filed_path IS NOT NULL
         ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, t.ordinal",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(FiledTrack {
                release: ReleaseId(row.get(0)?),
                file: FileId(row.get(1)?),
                path: PathBuf::from(row.get::<_, String>(2)?),
                title: row.get(3)?,
                artist: row.get(4)?,
                album: row.get(5)?,
                year: u16::try_from(row.get::<_, Option<i64>>(6)?.unwrap_or(0))
                    .ok()
                    .filter(|year| *year > 0),
                genres: serde_json::from_str(&row.get::<_, String>(7)?).unwrap_or_default(),
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// What one track's retag-and-rename would do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Plan {
    /// Already named and tagged as Discogs says: nothing to do.
    Leave,
    /// Move to `target` (and retag in place).
    Move { target: PathBuf },
}

/// The folder a release's files belong in: the one it already has. A release's album folder is decided when its
/// first track is filed (`pick_album_folder`), so a rename never moves a whole album — the user may have organised
/// alongside it.
#[must_use]
pub fn album_folder(track: &FiledTrack) -> PathBuf {
    track
        .path
        .parent()
        .map_or_else(PathBuf::new, Path::to_path_buf)
}

/// The name Discogs gives a track's file, in the release's own folder.
#[must_use]
pub fn planned_name(track: &FiledTrack, folder: &Path) -> PathBuf {
    let current_name = track
        .path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let file_name = library_track_file_name(&track.title, &current_name);
    folder.join(clean_file_name(&file_name))
}

/// What one track's plan is, given where its release's files live. A file whose stem is already the track's name is
/// left alone even if it carries a counter: `Paper Girl (2).flac` is a legitimate second copy the user may keep.
#[must_use]
pub fn plan_for(track: &FiledTrack, folder: &Path) -> Plan {
    let target = planned_name(track, folder);
    let named = |path: &Path| {
        let stem = path
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        stem == track.title.to_lowercase()
            || stem.starts_with(&format!("{} (", track.title.to_lowercase()))
    };
    if named(&track.path) {
        return Plan::Leave;
    }
    if target == track.path {
        Plan::Leave
    } else {
        Plan::Move { target }
    }
}

/// One duplicate group: files that are the same track, by the key the library uses to recognise one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Duplicates {
    /// The track and the files holding it; more than one means a copy is redundant.
    pub title: String,
    pub release: ReleaseId,
    pub files: Vec<FileId>,
}

/// Files a release holds twice for one track. `library_stem` is the key, so a position difference or a "(2)" copy
/// counter does not hide a duplicate — the same rule the filing gate uses.
#[must_use]
pub fn duplicates(tracks: &[FiledTrack]) -> Vec<Duplicates> {
    let mut by_key: BTreeMap<(ReleaseId, String), Vec<FileId>> = BTreeMap::new();
    let mut titles: BTreeMap<(ReleaseId, String), String> = BTreeMap::new();
    for track in tracks {
        let name = track
            .path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let key = library_stem(&name, Some(&track.artist));
        by_key
            .entry((track.release, key.clone()))
            .or_default()
            .push(track.file);
        titles
            .entry((track.release, key))
            .or_insert_with(|| track.title.clone());
    }
    by_key
        .into_iter()
        .filter(|(_, files)| files.len() > 1)
        .map(|(key, files)| Duplicates {
            title: titles.get(&key).cloned().unwrap_or_default(),
            release: key.0,
            files,
        })
        .collect()
}

/// What a retag-and-rename pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Renamed {
    pub moved: u32,
    pub left: u32,
    /// Failures, so a permission problem on one file does not stop the pass.
    pub failed: Vec<String>,
}

/// Runs the plans through the filesystem. `dry_run` counts what would happen and touches nothing.
pub fn rename_all(fs: &dyn LibraryFs, plans: &[(&FiledTrack, Plan)], dry_run: bool) -> Renamed {
    let mut result = Renamed::default();
    for (track, plan) in plans {
        let Plan::Move { target } = plan else {
            result.left = result.left.saturating_add(1);
            continue;
        };
        if dry_run {
            result.moved = result.moved.saturating_add(1);
            continue;
        }
        match fs.rename(&track.path, target) {
            Ok(()) => result.moved = result.moved.saturating_add(1),
            Err(error) => result
                .failed
                .push(format!("{}: {error}", track.path.display())),
        }
    }
    result
}

/// Rewrites every filed path from `from` to `to`. The files are assumed already moved; this makes the store agree.
/// Returns how many rows changed.
pub fn rewrite_paths(conn: &Connection, from: &Path, to: &Path) -> Result<u32, StoreError> {
    let mut statement =
        conn.prepare("SELECT release_id, filed_path FROM tracks WHERE filed_path IS NOT NULL")?;
    let rows: Vec<(i64, String)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let mut updated = 0_u32;
    for (release, path) in rows {
        let Some(new_path) = repointed(Path::new(&path), from, to) else {
            continue;
        };
        conn.execute(
            "UPDATE tracks SET filed_path = ?1 WHERE release_id = ?2 AND filed_path = ?3",
            rusqlite::params![new_path.to_string_lossy().into_owned(), release, path],
        )?;
        updated = updated.saturating_add(1);
    }
    Ok(updated)
}

/// Every filed path rewritten to sit under `from`'s replacement: what repointing the root does to the store.
#[must_use]
pub fn repointed(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    path.strip_prefix(from).ok().map(|rest| to.join(rest))
}

impl crate::App {
    /// Rewrites every filed path from one library root to another (14.3). The user moved the folder; this makes the
    /// store say so.
    pub async fn repoint_library_root(&self, from: &Path, to: &Path) -> Result<u32, StoreError> {
        let from = from.to_path_buf();
        let to = to.to_path_buf();
        self.writer()
            .call(move |conn| rewrite_paths(conn, &from, &to))
            .await
            .map_err(StoreError::from)?
    }
}
