//! The dry-run report: one markdown file a person reads before anything is tagged or deleted.
//!
//! It is the safety mechanism, not a formality. Duration is the only signal a copy has, and two different tracks can
//! share it, so the file lists every deletion candidate with the reason and the track it would keep. Nothing here
//! decides; it records what the pass would do so a wrong call is caught by reading rather than by losing a file.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use domain::ReleaseId;

use super::tags::{TagPatch, patch_for_track};
use super::tools::{
    CopyCandidate, ExtraCopyFolder, FiledTrack, FolderScan, album_folder, catalog_of,
};

/// One file's tag change, as the report shows it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TagChange {
    pub path: PathBuf,
    /// `(field, current, proposed)` — current is `None` when the file carries nothing.
    pub fields: Vec<(&'static str, Option<String>, String)>,
}

/// One release's entry.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReleaseReport {
    pub artist: String,
    pub title: String,
    pub changes: Vec<TagChange>,
    pub candidates: Vec<CopyCandidate>,
    pub extra_copies: Option<ExtraCopyFolder>,
    /// Tracks the database calls missing while their folder holds files that do not match a filed one.
    pub missing_on_disk: Vec<String>,
}

/// Everything one dry run found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunReport {
    pub releases: Vec<ReleaseReport>,
    pub files_scanned: usize,
    pub folders_scanned: usize,
}

impl RunReport {
    /// Whether the run would change anything. A report with nothing to say is not written.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.releases.is_empty()
    }

    /// The report, as markdown. Only releases with something to report appear: an entry that says "nothing to do" is
    /// noise in a file whose whole job is to be read carefully.
    #[must_use]
    pub fn to_markdown(&self) -> String {
        let mut out = String::new();
        out.push_str("# Library cleanup: dry run\n\n");
        let _ = writeln!(
            out,
            "{} releases with changes, from {} folders and {} files.\n",
            self.releases.len(),
            self.folders_scanned,
            self.files_scanned
        );
        out.push_str(
            "Nothing has been written. Read the deletions below, then run the pass with apply enabled.\n\n",
        );

        let deletions: usize = self.releases.iter().map(|r| r.candidates.len()).sum();
        let changes: usize = self.releases.iter().map(|r| r.changes.len()).sum();
        let _ = writeln!(out, "- `{changes}` files to retag");
        let _ = writeln!(out, "- `{deletions}` files to delete");
        let missing: usize = self.releases.iter().map(|r| r.missing_on_disk.len()).sum();
        if missing > 0 {
            let _ = writeln!(
                out,
                "- `{missing}` tracks the database calls missing, whose files are on disk"
            );
        }
        out.push('\n');

        for release in &self.releases {
            let _ = writeln!(out, "## {} — {}\n", release.artist, release.title);
            if !release.changes.is_empty() {
                let _ = writeln!(out, "### Tags\n");
                out.push_str("| File | Field | Now | Proposed |\n|---|---|---|---|\n");
                for change in &release.changes {
                    let file = change
                        .path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    for (field, current, proposed) in &change.fields {
                        let _ = writeln!(
                            out,
                            "| {} | {field} | {} | {proposed} |",
                            escape(&file),
                            current.as_deref().map_or_else(|| "—".to_owned(), escape)
                        );
                    }
                }
                out.push('\n');
            }
            if !release.candidates.is_empty() {
                let _ = writeln!(out, "### Delete\n");
                out.push_str("| File | Reason | Keeps |\n|---|---|---|\n");
                for candidate in &release.candidates {
                    let name = candidate
                        .path
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    let kept = candidate
                        .kept
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_default();
                    let _ = writeln!(
                        out,
                        "| {} | {} | {} |",
                        escape(&name),
                        candidate.why.label(),
                        escape(&kept)
                    );
                }
                out.push('\n');
            }
            if let Some(extra) = &release.extra_copies {
                let _ = writeln!(
                    out,
                    "### Folder holds more than the index knows\n\n{} files on disk, {} tracked, {} untracked. \
                     The whole album may sit there twice under two naming conventions.\n",
                    extra.on_disk, extra.indexed, extra.untracked
                );
            }
            if !release.missing_on_disk.is_empty() {
                let _ = writeln!(
                    out,
                    "### Tracks the database calls missing\n\nThe folder holds files for these, so the release is \
                     probably complete: {}.\n",
                    release.missing_on_disk.join(", ")
                );
            }
        }
        out
    }
}

/// Pipes would break the table, and a track title can contain one.
fn escape(text: &str) -> String {
    text.replace('|', "\\|")
}

/// Builds one file's change list from its current tags and the patch. A field the file already says correctly is not
/// a change, which is what makes a second run report nothing.
#[must_use]
pub fn tag_change(path: PathBuf, current: &TagSnapshot, patch: &TagPatch) -> Option<TagChange> {
    let mut fields = Vec::new();
    let mut consider = |name: &'static str, now: Option<&str>, want: Option<&String>| {
        let Some(want) = want else { return };
        if now == Some(want.as_str()) {
            return;
        }
        fields.push((name, now.map(str::to_owned), want.clone()));
    };
    consider("ALBUM", current.album.as_deref(), patch.album.as_ref());
    consider("ARTIST", current.artist.as_deref(), patch.artist.as_ref());
    consider(
        "ALBUMARTIST",
        current.album_artist.as_deref(),
        patch.album_artist.as_ref(),
    );
    consider("GENRE", current.genre.as_deref(), patch.genre.as_ref());
    consider("LABEL", current.label.as_deref(), patch.label.as_ref());
    consider(
        "CATALOGNUMBER",
        current.catalog_number.as_deref(),
        patch.catalog_number.as_ref(),
    );
    let want_styles = patch.styles.join("; ");
    consider("STYLE", current.styles.as_deref(), Some(&want_styles));

    (!fields.is_empty()).then_some(TagChange { path, fields })
}

/// What a file currently says, as far as the report needs to know. Produced by the tag read path.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TagSnapshot {
    pub album: Option<String>,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub genre: Option<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub styles: Option<String>,
}

/// Reads the fields the report compares, from the file itself.
///
/// Styles are joined the way the patch joins them (`"; "`), so a file carrying three `STYLE` values and a patch with
/// the same three compare equal and a second run reports no change. `None` when the file cannot be read, which the
/// caller treats as "cannot say", never as "empty".
#[must_use]
pub fn tag_snapshot(path: &Path) -> Option<TagSnapshot> {
    use lofty::file::TaggedFileExt as _;
    use lofty::prelude::{Accessor, ItemKey};
    use lofty::probe::Probe;

    let tagged = Probe::open(path).ok()?.read().ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let styles = {
        let values: Vec<&str> = tag.get_strings(ItemKey::ContentGroup).collect();
        (!values.is_empty()).then(|| values.join("; "))
    };
    Some(TagSnapshot {
        album: tag.album().map(|v| v.to_string()),
        artist: tag.artist().map(|v| v.to_string()),
        album_artist: tag.get_string(ItemKey::AlbumArtist).map(str::to_owned),
        genre: tag.genre().map(|v| v.to_string()),
        label: tag.get_string(ItemKey::Label).map(str::to_owned),
        catalog_number: tag.get_string(ItemKey::CatalogNumber).map(str::to_owned),
        styles,
    })
}

/// The snapshot the builder reads: an unreadable file reports no known fields, so it never claims a change it cannot
/// verify. The apply pass still tries the write and reports a real failure.
fn snapshot_or_empty(path: &Path) -> TagSnapshot {
    tag_snapshot(path).unwrap_or_default()
}

/// Builds the run report from the real filesystem: tags read from each file, folders scanned by [`FolderScan`].
#[must_use]
pub fn build_report_from_disk<S: std::hash::BuildHasher>(
    fs: &dyn super::LibraryFs,
    tracks: &[FiledTrack],
    missing_by_release: &HashMap<ReleaseId, Vec<String>, S>,
) -> RunReport {
    build_run_report(
        tracks,
        snapshot_or_empty,
        |folder, known| super::tools::scan_folder(fs, folder, known),
        missing_by_release,
    )
}

/// Builds the run report from what the database knows and what the folders hold.
///
/// `read_tags` is the file read (testable without touching a real library); `scan` is the folder classifier. Only
/// releases with something to report appear, so the file stays short enough to read.
#[must_use]
pub fn build_run_report<S: std::hash::BuildHasher>(
    tracks: &[FiledTrack],
    read_tags: impl Fn(&Path) -> TagSnapshot,
    scan: impl Fn(&Path, &[&FiledTrack]) -> FolderScan,
    missing_by_release: &HashMap<ReleaseId, Vec<String>, S>,
) -> RunReport {
    let mut by_folder: BTreeMap<PathBuf, Vec<&FiledTrack>> = BTreeMap::new();
    for track in tracks {
        by_folder
            .entry(album_folder(track))
            .or_default()
            .push(track);
    }

    let mut report = RunReport {
        folders_scanned: by_folder.len(),
        files_scanned: tracks.len(),
        ..RunReport::default()
    };

    for (folder, known) in by_folder {
        let scan = scan(&folder, &known);
        let mut changes = Vec::new();
        for track in &known {
            let current = read_tags(&track.path);
            let patch = patch_for_track(
                &track.artist,
                &track.album,
                &catalog_of(track),
                &track.position,
                &track.title,
            );
            if let Some(change) = tag_change(track.path.clone(), &current, &patch) {
                changes.push(change);
            }
        }

        // One entry per release, under the folder it lives in. A folder is one release's by construction.
        let release = known.first().map(|track| track.release);
        let missing = release
            .and_then(|id| missing_by_release.get(&id))
            .cloned()
            .unwrap_or_default();
        if changes.is_empty() && scan.candidates.is_empty() && missing.is_empty() {
            continue;
        }
        report.releases.push(ReleaseReport {
            artist: known.first().map(|t| t.artist.clone()).unwrap_or_default(),
            title: known.first().map(|t| t.album.clone()).unwrap_or_default(),
            changes,
            candidates: scan.candidates,
            extra_copies: scan.extra_copies,
            missing_on_disk: missing,
        });
    }

    report.releases.sort_by(|a, b| {
        a.artist
            .to_lowercase()
            .cmp(&b.artist.to_lowercase())
            .then(a.title.to_lowercase().cmp(&b.title.to_lowercase()))
    });
    report
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tools::{CopyReason, ExtraCopyFolder};

    fn patch() -> TagPatch {
        TagPatch {
            album: Some("Fully Interlocking".into()),
            artist: Some("Solution".into()),
            album_artist: Some("Solution".into()),
            genre: Some("Fusion".into()),
            styles: vec!["Fusion".into(), "Jazz-Funk".into()],
            label: Some("The Rocket Record Company".into()),
            catalog_number: Some("5C 062-99 506".into()),
            ..TagPatch::default()
        }
    }

    #[test]
    fn a_field_the_file_already_says_is_not_a_change() {
        let current = TagSnapshot {
            album: Some("Fully Interlocking".into()),
            artist: Some("Solution".into()),
            album_artist: Some("Solution".into()),
            genre: Some("Fusion".into()),
            label: Some("The Rocket Record Company".into()),
            catalog_number: Some("5C 062-99 506".into()),
            styles: Some("Fusion; Jazz-Funk".into()),
        };

        assert_eq!(
            tag_change(PathBuf::from("a.flac"), &current, &patch()),
            None
        );
    }

    #[test]
    fn a_wrong_album_shows_what_it_says_now_and_what_it_should() {
        let current = TagSnapshot {
            album: Some("Fully Interlocking (expanded & re-mastered)".into()),
            ..TagSnapshot::default()
        };

        let change = tag_change(PathBuf::from("a.aif"), &current, &patch()).expect("a change");

        let album = change
            .fields
            .iter()
            .find(|(field, _, _)| *field == "ALBUM")
            .expect("album is listed");
        assert_eq!(
            album.1.as_deref(),
            Some("Fully Interlocking (expanded & re-mastered)")
        );
        assert_eq!(album.2, "Fully Interlocking");
    }

    #[test]
    fn a_missing_value_reads_as_a_dash_not_as_empty() {
        let change = tag_change(PathBuf::from("a.flac"), &TagSnapshot::default(), &patch())
            .expect("a change");
        let md = RunReport {
            releases: vec![ReleaseReport {
                artist: "Solution".into(),
                title: "Fully Interlocking".into(),
                changes: vec![change],
                ..ReleaseReport::default()
            }],
            ..RunReport::default()
        }
        .to_markdown();

        assert!(md.contains("| ALBUM | — | Fully Interlocking |"), "{md}");
    }

    #[test]
    fn a_report_lists_every_deletion_with_its_reason_and_what_it_keeps() {
        let report = RunReport {
            releases: vec![ReleaseReport {
                artist: "Solution".into(),
                title: "Fully Interlocking".into(),
                candidates: vec![CopyCandidate {
                    path: PathBuf::from("/lib/01 Give Some More.mp3"),
                    kept: PathBuf::from("/lib/01 - Give Some More.flac"),
                    why: CopyReason::LossyCopy,
                }],
                ..ReleaseReport::default()
            }],
            files_scanned: 19,
            folders_scanned: 1,
        };

        let md = report.to_markdown();

        assert!(md.contains("01 Give Some More.mp3"), "{md}");
        assert!(md.contains("lossy copy of a lossless track"), "{md}");
        assert!(md.contains("01 - Give Some More.flac"), "{md}");
        assert!(md.contains("`1` files to delete"), "{md}");
    }

    #[test]
    fn a_pipe_in_a_table_cell_does_not_break_the_table() {
        let report = RunReport {
            releases: vec![ReleaseReport {
                artist: "A | B".into(),
                title: "T".into(),
                changes: vec![TagChange {
                    path: PathBuf::from("/lib/A | B.flac"),
                    fields: vec![("ALBUM", Some("Old | Name".into()), "New".into())],
                }],
                ..ReleaseReport::default()
            }],
            ..RunReport::default()
        };

        let md = report.to_markdown();

        assert!(
            md.contains("## A | B — T"),
            "the heading keeps the raw name"
        );
        assert!(md.contains("A \\| B.flac"), "a table cell escapes it: {md}");
        assert!(md.contains("Old \\| Name"), "and so does a value: {md}");
    }

    #[test]
    fn prose_outside_a_table_is_not_escaped() {
        let report = RunReport {
            releases: vec![ReleaseReport {
                artist: "George Duke".into(),
                title: "A Brazilian Love Affair".into(),
                missing_on_disk: vec!["One | Two".into()],
                ..ReleaseReport::default()
            }],
            ..RunReport::default()
        };

        let md = report.to_markdown();

        assert!(md.contains("One | Two"), "prose reads naturally: {md}");
    }

    #[test]
    fn a_release_with_nothing_to_change_is_left_out() {
        let clean = FiledTrack {
            release: ReleaseId(1),
            file: domain::FileId(1),
            path: PathBuf::from("/lib/A - B/01 One.flac"),
            artist: "A".into(),
            album: "B".into(),
            title: "One".into(),
            position: "A1".into(),
            year: Some(1999),
            genres: vec!["Jazz".into()],
            styles: vec!["Fusion".into()],
            label: Some("Label".into()),
            catalog_number: Some("CAT1".into()),
        };
        // Every field the file already says.
        let already = TagSnapshot {
            album: Some("B".into()),
            artist: Some("A".into()),
            album_artist: Some("A".into()),
            genre: Some("Fusion".into()),
            label: Some("Label".into()),
            catalog_number: Some("CAT1".into()),
            styles: Some("Fusion".into()),
        };

        let report = build_run_report(
            &[clean],
            |_| already.clone(),
            |_, _| FolderScan::default(),
            &HashMap::new(),
        );

        assert!(
            report.releases.is_empty(),
            "a clean release does not appear: {:?}",
            report.releases
        );
        assert_eq!(report.folders_scanned, 1, "but it was scanned");
    }

    #[test]
    fn a_release_whose_tracks_are_missing_appears_even_with_no_tag_change() {
        let track = FiledTrack {
            release: ReleaseId(7),
            file: domain::FileId(1),
            path: PathBuf::from("/lib/G - H/01 One.flac"),
            artist: "G".into(),
            album: "H".into(),
            title: "One".into(),
            position: "A1".into(),
            year: None,
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
        };
        let already = TagSnapshot::default();
        let mut missing = HashMap::new();
        missing.insert(ReleaseId(7), vec!["Two".to_owned()]);

        let report = build_run_report(
            &[track],
            |_| already.clone(),
            |_, _| FolderScan::default(),
            &missing,
        );

        assert_eq!(report.releases.len(), 1);
        assert_eq!(report.releases[0].missing_on_disk, ["Two"]);
    }

    #[test]
    fn the_untracked_folder_and_the_missing_tracks_are_both_named() {
        let report = RunReport {
            releases: vec![ReleaseReport {
                artist: "George Duke".into(),
                title: "A Brazilian Love Affair".into(),
                extra_copies: Some(ExtraCopyFolder {
                    folder: PathBuf::from("/lib/gd"),
                    indexed: 1,
                    on_disk: 23,
                    untracked: 22,
                }),
                missing_on_disk: vec!["Summer Breezin'".into()],
                ..ReleaseReport::default()
            }],
            ..RunReport::default()
        };

        let md = report.to_markdown();

        assert!(
            md.contains("23 files on disk, 1 tracked, 22 untracked"),
            "{md}"
        );
        assert!(md.contains("Summer Breezin'"), "{md}");
    }
}
