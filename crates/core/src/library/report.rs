//! The dry-run report: one markdown file a person reads before anything is tagged or deleted.
//!
//! It is the safety mechanism, not a formality. Duration is the only signal a copy has, and two different tracks can
//! share it, so the file lists every deletion candidate with the reason and the track it would keep. Nothing here
//! decides; it records what the pass would do so a wrong call is caught by reading rather than by losing a file.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use serde::{Serialize, Serializer};

use domain::ReleaseId;

use super::tags::{TagPatch, patch_for_track};
use super::tools::{
    CopyCandidate, ExtraCopyFolder, FiledTrack, FolderScan, album_folder, catalog_of,
};

/// One file's tag change, as the report shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct TagChange {
    pub path: PathBuf,
    /// `(field, current, proposed)` — current is `None` when the file carries nothing.
    #[serde(serialize_with = "fields_as_objects")]
    pub fields: Vec<(&'static str, Option<String>, String)>,
}

/// The JSON shape of a tag change: `{ "field": …, "current": …, "proposed": … }`, so a script or a model reads it
/// without knowing this struct's layout.
fn fields_as_objects<S: Serializer>(
    fields: &[(&'static str, Option<String>, String)],
    serializer: S,
) -> Result<S::Ok, S::Error> {
    #[derive(Serialize)]
    struct FieldJson<'a> {
        field: &'a str,
        current: Option<&'a str>,
        proposed: &'a str,
    }

    let objects: Vec<FieldJson<'_>> = fields
        .iter()
        .map(|(field, current, proposed)| FieldJson {
            field,
            current: current.as_deref(),
            proposed,
        })
        .collect();
    objects.serialize(serializer)
}

/// One release's entry.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct ReleaseReport {
    pub artist: String,
    pub title: String,
    pub changes: Vec<TagChange>,
    pub candidates: Vec<CopyCandidate>,
    pub extra_copies: Option<ExtraCopyFolder>,
    /// Tracks the database calls missing while their folder holds files that do not match a filed one.
    pub missing_on_disk: Vec<MissingButPresent>,
}

/// Everything one dry run found.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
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
                    "### Tracks the database calls missing, whose files are on disk\n"
                );
                for entry in &release.missing_on_disk {
                    let _ = writeln!(out, "- {} — `{}`", entry.title, escape(&entry.file));
                }
                out.push('\n');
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
    // An empty style list is not a change: a release with no styles writes none, and a file without a `STYLE` field
    // already says exactly that.
    if !patch.styles.is_empty() {
        let want_styles = patch.styles.join("; ");
        consider("STYLE", current.styles.as_deref(), Some(&want_styles));
    }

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

    let tagged = Probe::open(path)
        .ok()?
        .options(
            // Cover art is the expensive part: a FLAC's picture block can be megabytes, and seeking past it on a
            // network share is what made this read take seconds per file. The report compares six text fields.
            lofty::config::ParseOptions::new().read_cover_art(false),
        )
        .read()
        .ok()?;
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
        label: tag
            .get_string(ItemKey::Label)
            // In ID3v2 both keys map to the same frame (`TPUB`), but reading it back through `Label` returns nothing,
            // so an MP3's label looked absent and the pass rewrote every MP3 on every run.
            .or_else(|| tag.get_string(ItemKey::Publisher))
            .map(str::to_owned),
        catalog_number: tag.get_string(ItemKey::CatalogNumber).map(str::to_owned),
        styles,
    })
}

/// A track the database calls missing, with the file in its folder that looks like it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MissingButPresent {
    pub release: ReleaseId,
    pub position: String,
    pub title: String,
    /// The file whose name starts with the track's position (`01`, `A1`).
    pub file: String,
    /// The full path, which is what the "file it" action needs.
    pub path: PathBuf,
}

/// Finds the missing tracks whose files the folder actually holds.
///
/// A release with missing tracks is not evidence of anything: most are simply not downloaded. This pairs a missing
/// track with a file whose name starts with the same number as the track's position, which is the rule the legacy
/// import used to match files to a tracklist. Nothing matched means nothing reported, so the report never claims a
/// release is complete without a file to show for it.
#[must_use]
pub fn missing_but_present(
    release: ReleaseId,
    folder: &Path,
    tracks: &[(String, String)],
    on_disk: &[String],
) -> Vec<MissingButPresent> {
    let mut found = Vec::new();
    for (position, title) in tracks {
        let Some(number) = leading_number(position).filter(|n| *n > 0) else {
            continue;
        };
        let matched = on_disk.iter().find(|name| {
            name.rsplit(['\\', '/'])
                .next()
                .and_then(|base| base.split([' ', '-', '.']).next())
                .and_then(leading_number)
                == Some(number)
        });
        if let Some(file) = matched {
            found.push(MissingButPresent {
                release,
                position: position.clone(),
                title: title.clone(),
                file: file.clone(),
                path: folder.join(file),
            });
        }
    }
    found
}

/// The digits a name starts with. `"A2"` and `"02 - Second"` both give 2.
fn leading_number(text: &str) -> Option<u32> {
    text.trim()
        .trim_start_matches(|c: char| !c.is_ascii_digit())
        .chars()
        .take_while(char::is_ascii_digit)
        .collect::<String>()
        .parse()
        .ok()
}

/// How many files the pass touches at once.
///
/// Every read and every tag write is a `stat` plus a header open on a network share, where one costs tens of
/// milliseconds. Reading the library one file at a time took ten minutes; writing tags serially reached two folders in
/// an hour. Unbounded fan-out is worse rather than better on the same share (the Node app measured 4 of 120 probes
/// blocked at 120 parallel stats against 0 for a small fixed limit), so the bound is small.
pub const FILE_CONCURRENCY: usize = 8;

/// Kept for the name the read path uses; the value is shared with the tag writes.
pub const READ_CONCURRENCY: usize = FILE_CONCURRENCY;

/// Builds the run report from the real filesystem, reading the files concurrently.
///
/// [`build_run_report`] is the serial form; this is what the app calls, because the library is usually a network
/// share and one file read costs tens of milliseconds. The scan stays serial: one `readdir` per folder is cheap
/// beside a per-file open, and it keeps the folder order stable for the report.
#[must_use]
/// `canceled` is checked between file reads and between folders, so a Stop lands within one file; a pass that was
/// stopped returns `None` rather than a half-read report nobody should act on.
pub fn build_report_from_disk<S: std::hash::BuildHasher + Sync>(
    fs: &dyn super::LibraryFs,
    tracks: &[FiledTrack],
    missing_by_release: &HashMap<ReleaseId, Vec<(String, String)>, S>,
    canceled: impl Fn() -> bool + Sync + Send,
    on_progress: Option<&(dyn Fn(u32, u32) + Sync)>,
) -> Option<RunReport> {
    use std::sync::Mutex;

    // Borrowed, not moved: every worker checks the same flag, and the caller's value is still readable after the
    // scope to decide whether the pass was stopped.
    let canceled = &canceled;
    let snapshots: Vec<Mutex<Option<TagSnapshot>>> =
        tracks.iter().map(|_| Mutex::new(None)).collect();
    let next = std::sync::atomic::AtomicUsize::new(0);
    let finished = std::sync::atomic::AtomicUsize::new(0);
    let tag_total = u32::try_from(tracks.len()).unwrap_or(u32::MAX);
    let report = |done: usize| {
        if let Some(on_progress) = on_progress {
            on_progress(u32::try_from(done).unwrap_or(u32::MAX), tag_total);
        }
    };

    std::thread::scope(|scope| {
        let workers = READ_CONCURRENCY.min(tracks.len().max(1));
        for _ in 0..workers {
            let next = &next;
            let finished = &finished;
            let snapshots = &snapshots;
            scope.spawn(move || {
                loop {
                    if canceled() {
                        break;
                    }
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(track) = tracks.get(index) else {
                        break;
                    };
                    // `build_run_report` skips a tagged, unchanged file itself; reading it here would defeat that.
                    if !track.already_tagged() {
                        let read = tag_snapshot(&track.path);
                        *snapshots[index]
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner) = read;
                    }
                    let done = finished.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                    report(done);
                }
            });
        }
    });
    if canceled() {
        return None;
    }
    let snapshots: Vec<TagSnapshot> = snapshots
        .into_iter()
        .map(|slot| {
            slot.into_inner()
                .unwrap_or_else(std::sync::PoisonError::into_inner)
                .unwrap_or_default()
        })
        .collect();
    let mut by_path: HashMap<PathBuf, TagSnapshot> = HashMap::with_capacity(tracks.len());
    for (track, snapshot) in tracks.iter().zip(snapshots) {
        by_path.insert(track.path.clone(), snapshot);
    }

    let report = build_run_report(
        tracks,
        |path| by_path.get(path).cloned().unwrap_or_default(),
        // Once stopped, each remaining folder is classified as empty: the loop finishes at once and the caller gets
        // `None`, never a report built from half a library.
        |folder, known| {
            if canceled() {
                FolderScan::default()
            } else {
                super::tools::scan_folder(fs, folder, known)
            }
        },
        |folder| {
            if canceled() {
                Vec::new()
            } else {
                fs.file_names_in(folder).unwrap_or_default()
            }
        },
        missing_by_release,
    );
    if canceled() { None } else { Some(report) }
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
    list_folder: impl Fn(&Path) -> Vec<String>,
    missing_by_release: &HashMap<ReleaseId, Vec<(String, String)>, S>,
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
            // A file this app tagged and nothing has changed since needs no read: its tags are what the patch would
            // write, so comparing them finds nothing. This is what keeps a second run cheap on a network share.
            let current = if track.already_tagged() {
                track.expected_snapshot()
            } else {
                read_tags(&track.path)
            };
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
        let declared = release
            .and_then(|id| missing_by_release.get(&id))
            .cloned()
            .unwrap_or_default();
        // Only the ones the folder actually holds a file for. A missing track whose file is absent is just not
        // downloaded, and claiming otherwise would be the report inventing a problem.
        let missing = match release {
            Some(release) if !declared.is_empty() => {
                missing_but_present(release, &folder, &declared, &list_folder(&folder))
            }
            _ => Vec::new(),
        };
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
    #![expect(
        clippy::disallowed_methods,
        reason = "the skip test writes a real file, because reading its size is what is under test"
    )]

    use super::*;
    use crate::library::tools::{CopyReason, ExtraCopyFolder};

    #[test]
    fn the_json_plan_has_one_object_per_field() {
        let change = TagChange {
            path: PathBuf::from("/lib/Album/a.flac"),
            fields: vec![
                ("ALBUM", Some("Old".to_owned()), "New".to_owned()),
                ("GENRE", None, "House".to_owned()),
            ],
        };

        let json = serde_json::to_value(&change).expect("a tag change serializes");

        assert_eq!(json["fields"][0]["field"], "ALBUM");
        assert_eq!(json["fields"][0]["current"], "Old");
        assert_eq!(json["fields"][0]["proposed"], "New");
        assert!(
            json["fields"][1]["current"].is_null(),
            "an absent tag is null"
        );
    }

    #[test]
    fn a_canceled_pass_returns_no_report() {
        let missing = HashMap::new();
        let report =
            build_report_from_disk(&crate::library::StdLibraryFs, &[], &missing, || true, None);
        assert!(
            report.is_none(),
            "a canceled pass must not hand back a report"
        );
    }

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
                missing_on_disk: vec![MissingButPresent {
                    release: ReleaseId(1),
                    position: "1".into(),
                    title: "One | Two".into(),
                    file: "01 One.flac".into(),
                    path: PathBuf::from("/lib/gd/01 One.flac"),
                }],
                ..ReleaseReport::default()
            }],
            ..RunReport::default()
        };

        let md = report.to_markdown();

        assert!(md.contains("One | Two"), "prose reads naturally: {md}");
    }

    #[test]
    fn a_file_this_app_tagged_is_not_read_again() {
        let dir = std::env::temp_dir().join(format!("dss-tagged-{}", std::process::id()));
        drop(std::fs::remove_dir_all(&dir));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("One.flac");
        std::fs::write(&path, b"some bytes").unwrap();
        let size = i64::try_from(std::fs::metadata(&path).unwrap().len()).unwrap();

        let mut track = FiledTrack {
            release: ReleaseId(1),
            file: domain::FileId(1),
            path: path.clone(),
            artist: "A".into(),
            album: "B".into(),
            title: "One".into(),
            position: "A1".into(),
            year: None,
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
            tagged_size: Some(size),
            tagged_at: Some(1),
        };

        // Already tagged and unchanged, so the pass must not read it. The reader panics if it is called: passing
        // proves the skip.
        assert!(track.already_tagged(), "unchanged since the write");
        let report = build_run_report(
            std::slice::from_ref(&track),
            |_| panic!("a tagged, unchanged file must not be read"),
            |_, _| FolderScan::default(),
            |_| Vec::new(),
            &HashMap::new(),
        );
        assert!(
            report.releases.is_empty(),
            "nothing was read, so nothing changed"
        );

        // A different size means another tool touched it, so it is read again.
        track.tagged_size = Some(size - 1);
        assert!(!track.already_tagged(), "a size change defeats the skip");
        drop(std::fs::remove_dir_all(&dir));
    }

    #[test]
    fn a_file_never_tagged_by_this_app_is_read() {
        let track = FiledTrack {
            release: ReleaseId(1),
            file: domain::FileId(1),
            path: PathBuf::from("/lib/A - B/01 One.flac"),
            artist: "A".into(),
            album: "B".into(),
            title: "One".into(),
            position: "A1".into(),
            year: None,
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
            tagged_size: None,
            tagged_at: None,
        };

        assert!(
            !track.already_tagged(),
            "no marker means the tags are unknown"
        );
    }

    #[test]
    fn a_release_with_nothing_to_change_is_left_out() {
        let clean = FiledTrack {
            release: ReleaseId(1),
            file: domain::FileId(1),
            // Already named as the filing rules would name it, so the pass would not move it either.
            path: PathBuf::from("/lib/A - B/One.flac"),
            artist: "A".into(),
            album: "B".into(),
            title: "One".into(),
            position: "A1".into(),
            year: Some(1999),
            genres: vec!["Jazz".into()],
            styles: vec!["Fusion".into()],
            label: Some("Label".into()),
            catalog_number: Some("CAT1".into()),
            tagged_size: None,
            tagged_at: None,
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
            |_| Vec::new(),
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
    fn a_missing_track_appears_only_when_its_file_is_on_disk() {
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
            tagged_size: None,
            tagged_at: None,
        };
        let mut missing = HashMap::new();
        missing.insert(
            ReleaseId(7),
            vec![
                ("A2".to_owned(), "Two".to_owned()),
                ("A3".to_owned(), "Three".to_owned()),
            ],
        );

        // Only track 2 has a file; track 3 is simply not downloaded.
        let report = build_run_report(
            &[track],
            |_| TagSnapshot::default(),
            |_, _| FolderScan::default(),
            |_| vec!["01 One.flac".to_owned(), "02 Two.flac".to_owned()],
            &missing,
        );

        assert_eq!(report.releases.len(), 1);
        assert_eq!(
            report.releases[0].missing_on_disk,
            [MissingButPresent {
                release: ReleaseId(7),
                position: "A2".into(),
                title: "Two".into(),
                file: "02 Two.flac".into(),
                path: PathBuf::from("/lib/G - H/02 Two.flac"),
            }],
            "a missing track with no file is not reported"
        );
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
                    untracked_paths: Vec::new(),
                }),
                missing_on_disk: vec![MissingButPresent {
                    release: ReleaseId(1),
                    position: "2".into(),
                    title: "Summer Breezin'".into(),
                    file: "02 Summer Breezin'.flac".into(),
                    path: PathBuf::from("/lib/gd/02 Summer Breezin'.flac"),
                }],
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
