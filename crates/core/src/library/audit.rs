//! The three-way audit: what a filed track's store row, its own tags and its file name each say.
//!
//! The repair tools needed this to tell a wrong name from a wrong title. It is the same classification the offline
//! audit used: `agree` when the store title, the `TITLE` tag and the file name all say the same thing; `name_wrong`
//! when the file name is the odd one out; `title_wrong` when the store is; `tag_wrong` when the tag is;
//! `no_title_tag` when there is no title tag to compare; `disagree` when no two agree; plus the file-level
//! `missing_file` and `unreadable`.

use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicUsize, Ordering};

use domain::search::{library_stem, normalize_for_match};
use lofty::prelude::TaggedFileExt;

use crate::library::tools::FiledTrack;
use crate::library::track_title::file_key_of_title;

/// What the three-fold comparison concluded for one file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum AuditClass {
    NameWrong,
    TitleWrong,
    TagWrong,
    NoTitleTag,
    Disagree,
    MissingFile,
    Unreadable,
}

impl AuditClass {
    #[must_use]
    pub const fn key(self) -> &'static str {
        match self {
            Self::NameWrong => "name_wrong",
            Self::TitleWrong => "title_wrong",
            Self::TagWrong => "tag_wrong",
            Self::NoTitleTag => "no_title_tag",
            Self::Disagree => "disagree",
            Self::MissingFile => "missing_file",
            Self::Unreadable => "unreadable",
        }
    }
}

/// What reading a file's identity found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum IdentityRead {
    Tags {
        title: Option<String>,
        track: Option<String>,
    },
    Missing,
    Unreadable,
}

/// One file that is not `agree`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AuditRow {
    pub release: domain::ReleaseId,
    pub artist: String,
    pub album: String,
    pub position: String,
    pub stored: String,
    pub tag_title: Option<String>,
    pub tag_track: Option<String>,
    pub file: String,
    pub path: String,
    pub class: AuditClass,
}

/// The whole audit: how many agree, and every row that does not.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AuditReport {
    pub filed: usize,
    pub agree: usize,
    pub rows: Vec<AuditRow>,
}

impl AuditReport {
    /// How many rows fell in `class`.
    #[must_use]
    pub fn count(&self, class: AuditClass) -> usize {
        self.rows.iter().filter(|row| row.class == class).count()
    }
}

/// Audits every filed track. `read` is the file probe, so tests do not need real audio.
pub fn audit<F>(tracks: &[FiledTrack], read: F) -> AuditReport
where
    F: Fn(&Path) -> IdentityRead,
{
    let mut report = AuditReport {
        filed: tracks.len(),
        ..AuditReport::default()
    };
    for track in tracks {
        let read = read(&track.path);
        match classify(track, &read) {
            Some(class) => report.rows.push(row_for(track, &read, class)),
            None => report.agree += 1,
        }
    }
    report
}

/// Audits the real library, reading files with a small fixed worker pool: the library is usually a network share,
/// where one file open costs tens of milliseconds.
#[must_use]
pub fn audit_from_disk(tracks: &[FiledTrack]) -> AuditReport {
    let reads: Vec<Mutex<Option<IdentityRead>>> = tracks.iter().map(|_| Mutex::new(None)).collect();
    let next = AtomicUsize::new(0);
    let workers = crate::library::report::FILE_CONCURRENCY.min(tracks.len().max(1));
    std::thread::scope(|scope| {
        for _ in 0..workers {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, Ordering::Relaxed);
                    if index >= tracks.len() {
                        break;
                    }
                    let read = read_identity(&tracks[index].path);
                    if let Ok(mut slot) = reads[index].lock() {
                        *slot = Some(read);
                    }
                }
            });
        }
    });
    let mut report = AuditReport {
        filed: tracks.len(),
        ..AuditReport::default()
    };
    for (track, read) in tracks.iter().zip(&reads) {
        let read = read
            .lock()
            .ok()
            .and_then(|mut slot| slot.take())
            .unwrap_or(IdentityRead::Unreadable);
        match classify(track, &read) {
            Some(class) => report.rows.push(row_for(track, &read, class)),
            None => report.agree += 1,
        }
    }
    report
}

/// `None` means the store, the tag and the name agree.
fn classify(track: &FiledTrack, read: &IdentityRead) -> Option<AuditClass> {
    match read {
        IdentityRead::Missing => return Some(AuditClass::MissingFile),
        IdentityRead::Unreadable => return Some(AuditClass::Unreadable),
        IdentityRead::Tags { .. } => {}
    }
    let IdentityRead::Tags { title, .. } = read else {
        return Some(AuditClass::Disagree);
    };
    let stored = normalize_for_match(&track.title);
    let tag = normalize_for_match(title.as_deref().unwrap_or_default());
    let stem = track
        .path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let stem = stem
        .rsplit_once('.')
        .map_or(stem.as_str(), |(stem, _)| stem);
    let raw = normalize_for_match(stem);
    let stem_key = library_stem(&track.path.to_string_lossy(), Some(&track.artist));
    let names = |value: &str| value == raw || value == stem_key;
    let tag_empty = tag.is_empty();

    if stored.is_empty() && tag_empty {
        Some(AuditClass::Disagree)
    } else if tag_empty {
        Some(if names(&stored) {
            AuditClass::NoTitleTag
        } else {
            AuditClass::Disagree
        })
    } else if stored == tag && names(&tag) {
        None
    } else if stored == tag {
        Some(AuditClass::NameWrong)
    } else if names(&tag) {
        Some(AuditClass::TitleWrong)
    } else if names(&stored) {
        Some(AuditClass::TagWrong)
    } else {
        Some(AuditClass::Disagree)
    }
}

fn row_for(track: &FiledTrack, read: &IdentityRead, class: AuditClass) -> AuditRow {
    let (tag_title, tag_track) = match read {
        IdentityRead::Tags { title, track } => (title.clone(), track.clone()),
        IdentityRead::Missing | IdentityRead::Unreadable => (None, None),
    };
    AuditRow {
        release: track.release,
        artist: track.artist.clone(),
        album: track.album.clone(),
        position: track.position.clone(),
        stored: track.title.clone(),
        tag_title,
        tag_track,
        file: track
            .path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        path: track.path.to_string_lossy().into_owned(),
        class,
    }
}

/// Reads a real file's `TITLE` and `TRACKNUMBER`.
#[must_use]
pub fn read_identity(path: &Path) -> IdentityRead {
    if !path.is_file() {
        return IdentityRead::Missing;
    }
    let Ok(tagged) = lofty::read_from_path(path) else {
        return IdentityRead::Unreadable;
    };
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let (title, track) = match tag {
        Some(tag) => {
            use lofty::prelude::{Accessor, ItemKey};
            (
                tag.title().map(|title| title.to_string()),
                tag.get_string(ItemKey::TrackNumber).map(str::to_owned),
            )
        }
        None => (None, None),
    };
    IdentityRead::Tags { title, track }
}

/// The file-name key of a title, for the UI's "rename to" preview.
#[must_use]
pub fn title_key(title: &str) -> String {
    file_key_of_title(title)
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use domain::{FileId, ReleaseId};

    use super::*;

    fn track(path: &str, title: &str) -> FiledTrack {
        FiledTrack {
            release: ReleaseId(1),
            file: FileId(1),
            path: PathBuf::from(path),
            artist: "Artist".into(),
            album: "Album".into(),
            title: title.into(),
            position: "A1".into(),
            year: None,
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
            tagged_size: None,
            tagged_at: None,
        }
    }

    fn tags(title: &str, track: &str) -> IdentityRead {
        IdentityRead::Tags {
            title: Some(title.into()),
            track: Some(track.into()),
        }
    }

    #[test]
    fn a_missing_file_is_reported_not_guessed() {
        let report = audit(&[track("/lib/Album/Gone.flac", "Paper Girl")], |_| {
            IdentityRead::Missing
        });
        assert_eq!(report.rows[0].class, AuditClass::MissingFile);
    }

    #[test]
    fn an_unreadable_file_is_reported_not_guessed() {
        let report = audit(&[track("/lib/Album/Broken.flac", "Paper Girl")], |_| {
            IdentityRead::Unreadable
        });
        assert_eq!(report.rows[0].class, AuditClass::Unreadable);
    }

    #[test]
    fn a_name_that_is_not_the_title_is_name_wrong() {
        let report = audit(&[track("/lib/Album/Old Name.flac", "Paper Girl")], |_| {
            tags("Paper Girl", "A1")
        });
        assert_eq!(report.rows[0].class, AuditClass::NameWrong);
    }

    #[test]
    fn a_store_title_that_the_tag_contradicts_is_title_wrong() {
        let report = audit(
            &[track("/lib/Album/Paper Girl.flac", "Wrong Title")],
            |_| tags("Paper Girl", "A1"),
        );
        assert_eq!(report.rows[0].class, AuditClass::TitleWrong);
    }

    #[test]
    fn a_tag_that_the_store_and_name_contradict_is_tag_wrong() {
        let report = audit(&[track("/lib/Album/Paper Girl.flac", "Paper Girl")], |_| {
            tags("Another Title", "A1")
        });
        assert_eq!(report.rows[0].class, AuditClass::TagWrong);
    }

    #[test]
    fn a_file_whose_tag_is_missing_is_its_own_class() {
        let report = audit(&[track("/lib/Album/Paper Girl.flac", "Paper Girl")], |_| {
            IdentityRead::Tags {
                title: None,
                track: Some("A1".into()),
            }
        });
        assert_eq!(report.rows[0].class, AuditClass::NoTitleTag);
    }

    #[test]
    fn nothing_agreeing_is_disagree() {
        let report = audit(&[track("/lib/Album/Old Name.flac", "Paper Girl")], |_| {
            tags("Another Title", "A1")
        });
        assert_eq!(report.rows[0].class, AuditClass::Disagree);
    }
}
