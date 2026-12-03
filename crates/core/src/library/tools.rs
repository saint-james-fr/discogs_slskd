//! The library tools (14.3, P9/P10): find duplicate copies, retag and rename the library from Discogs data, and
//! repoint the library root. Each reads the store first, then changes files through the `LibraryFs` port, so a dry
//! run and a real pass share every decision.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use domain::search::{is_credited_variant, library_stem};
use domain::{FileId, ReleaseId};
use rusqlite::Connection;
use serde::Serialize;

use crate::library::{LibraryFs, clean_file_name, library_track_file_name, read_audio};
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
    /// The Discogs position ("A1", "3"). The patch writes it as the track number.
    pub position: String,
    pub year: Option<u16>,
    pub genres: Vec<String>,
    /// Discogs styles, which `STYLE` receives and `GENRE` takes its one value from.
    pub styles: Vec<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    /// The size this app left the file at when it last wrote its tags, and when. `None` means never tagged by this
    /// app, so the file's tags are unknown and it is read.
    pub tagged_size: Option<i64>,
    pub tagged_at: Option<i64>,
}

impl FiledTrack {
    /// Whether this app wrote the file's tags and nothing has changed the file since.
    ///
    /// A size change is the signal: tagging rewrites bytes but not length, so a different length means another tool
    /// touched the file and its tags must be read again. An unreadable size falls back to reading, never to assuming.
    #[must_use]
    pub fn already_tagged(&self) -> bool {
        let Some(recorded) = self.tagged_size else {
            return false;
        };
        if self.tagged_at.is_none() {
            return false;
        }
        std::fs::metadata(&self.path)
            .is_ok_and(|meta| i64::try_from(meta.len()).ok() == Some(recorded))
    }

    /// What the file says, per this app's own last write.
    ///
    /// Only valid when [`Self::already_tagged`] holds. The values come from the same patch the pass would write, so a
    /// release whose Discogs data has not changed since compares equal and reports nothing.
    #[must_use]
    pub fn expected_snapshot(&self) -> super::report::TagSnapshot {
        let patch = super::tags::patch_for_track(
            &self.artist,
            &self.album,
            &catalog_of(self),
            &self.position,
            &self.title,
        );
        super::report::TagSnapshot {
            album: patch.album.clone(),
            artist: patch.artist.clone(),
            album_artist: patch.album_artist.clone(),
            genre: patch.genre.clone(),
            label: patch.label.clone(),
            catalog_number: patch.catalog_number.clone(),
            styles: (!patch.styles.is_empty()).then(|| patch.styles.join("; ")),
        }
    }
}

/// Every filed track with a known path, so a tool can work from one query.
pub fn filed_tracks(conn: &Connection) -> Result<Vec<FiledTrack>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT t.release_id, t.filed_file_id, t.filed_path, t.title, r.artist, r.title, r.year, r.genres,
                r.styles, r.label, r.catalog_number, t.position, t.tagged_size, t.tagged_at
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
                styles: serde_json::from_str(&row.get::<_, String>(8)?).unwrap_or_default(),
                label: row.get(9)?,
                catalog_number: row.get(10)?,
                position: row.get(11)?,
                tagged_size: row.get(12)?,
                tagged_at: row.get(13)?,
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

/// One filed copy inside a duplicate group (path is the identity — `FileId` may collide after a legacy import).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuplicateCopy {
    pub file: FileId,
    pub position: String,
    pub path: PathBuf,
}

/// One duplicate group: files that are the same track, by the key the library uses to recognise one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Duplicates {
    /// The track and the files holding it; more than one means a copy is redundant.
    pub title: String,
    pub release: ReleaseId,
    pub copies: Vec<DuplicateCopy>,
    /// A credited variant is the weaker claim: two spellings of one title, paired only because their lengths agree.
    /// A plain copy is the same key twice, which the filing gate already calls one track.
    pub credited_variant: bool,
}

impl Duplicates {
    #[must_use]
    pub fn files(&self) -> Vec<FileId> {
        self.copies.iter().map(|copy| copy.file).collect()
    }
}

/// Files a release holds twice for one track, in two passes over the same folder.
///
/// One: `library_stem` is the key, so a position difference or a "(2)" copy counter does not hide a duplicate — the
/// same rule the filing gate uses.
///
/// Two: a folder can hold the same album twice under two naming conventions, one of which repeats the performing
/// artist in the file name ("1. The 24-Carat Black - Synopsis One…" beside "01. Synopsis One…"). The release artist
/// cannot strip that credit, so the two keys differ by exactly it and pass one never pairs them; today's
/// `cleanup.ts` handles that with `isCreditedVariant`, and its rule (a short credit prefix on the same tail) is
/// ported here. Names alone are too weak to act on, so a credited pair is only reported when the folder can prove
/// the two hold the same audio: both lengths readable and agreeing within [`SAME_PERFORMANCE_SECS`].
///
/// Nothing here deletes. A duplicate is a claim about which file to keep, and that call is the reader's.
#[must_use]
pub fn duplicates(tracks: &[FiledTrack]) -> Vec<Duplicates> {
    let mut groups = exact_duplicates(tracks);
    groups.extend(credited_duplicates(tracks, &groups));
    groups
}

/// A different rip of one performance, not two recordings: several seconds apart at most, where two takes of a
/// track differ by far more. The 0.5 s tolerance the same-name pass uses is for copies of *one* file.
const SAME_PERFORMANCE_SECS: f64 = 5.0;

fn exact_duplicates(tracks: &[FiledTrack]) -> Vec<Duplicates> {
    let mut by_key: BTreeMap<(ReleaseId, String), Vec<&FiledTrack>> = BTreeMap::new();
    for track in tracks {
        by_key
            .entry((track.release, stem_of(track)))
            .or_default()
            .push(track);
    }
    by_key
        .into_iter()
        .filter_map(|((release, _), group)| {
            // Path is identity: a legacy import can leave every row on `filed_file_id = 0`.
            let mut seen_paths = std::collections::HashSet::new();
            let mut title = String::new();
            let copies: Vec<DuplicateCopy> = group
                .into_iter()
                .filter(|track| seen_paths.insert(track.path.as_path()))
                .map(|track| {
                    if title.is_empty() {
                        title.clone_from(&track.title);
                    }
                    DuplicateCopy {
                        file: track.file,
                        position: track.position.clone(),
                        path: track.path.clone(),
                    }
                })
                .collect();
            (copies.len() > 1).then_some(Duplicates {
                title,
                release,
                copies,
                credited_variant: false,
            })
        })
        .collect()
}

/// The second pass: one file per (release, stem) that pass one left alone, paired with another by credited title.
fn credited_duplicates(tracks: &[FiledTrack], taken: &[Duplicates]) -> Vec<Duplicates> {
    let paired: std::collections::HashSet<PathBuf> = taken
        .iter()
        .flat_map(|group| group.copies.iter().map(|copy| copy.path.clone()))
        .collect();
    let loose: Vec<(&FiledTrack, String)> = tracks
        .iter()
        .filter(|track| !paired.contains(&track.path))
        .map(|track| (track, stem_of(track)))
        .collect();

    let mut used = std::collections::HashSet::new();
    let mut groups = Vec::new();
    for (track, key) in &loose {
        if used.contains(&track.path) {
            continue;
        }
        let Some((other, other_key)) = loose.iter().find(|(other, other_key)| {
            other.release == track.release
                && other.path != track.path
                && !used.contains(&other.path)
                && is_credited_variant(other_key, key)
                && same_performance(track, other)
        }) else {
            continue;
        };
        used.insert(track.path.clone());
        used.insert(other.path.clone());
        // The plainer name is the one to keep, so it comes first, and it names the group.
        let (kept, extra) = if key.len() <= other_key.len() {
            (*track, *other)
        } else {
            (*other, *track)
        };
        groups.push(Duplicates {
            title: kept.title.clone(),
            release: track.release,
            copies: vec![
                DuplicateCopy {
                    file: kept.file,
                    position: kept.position.clone(),
                    path: kept.path.clone(),
                },
                DuplicateCopy {
                    file: extra.file,
                    position: extra.position.clone(),
                    path: extra.path.clone(),
                },
            ],
            credited_variant: true,
        });
    }
    groups
}

/// Both files must have a readable length and agree within [`SAME_PERFORMANCE_SECS`]; an unreadable header proves
/// nothing, so it never pairs.
fn same_performance(left: &FiledTrack, right: &FiledTrack) -> bool {
    let secs = |track: &FiledTrack| {
        read_audio(&track.path)
            .and_then(|truth| truth.duration_secs)
            .map(f64::from)
    };
    match (secs(left), secs(right)) {
        (Some(left), Some(right)) => (left - right).abs() <= SAME_PERFORMANCE_SECS,
        _ => false,
    }
}

fn stem_of(track: &FiledTrack) -> String {
    track
        .path
        .file_name()
        .map(|name| library_stem(&name.to_string_lossy(), Some(&track.artist)))
        .unwrap_or_default()
}

/// Formats that keep every sample, and ones that throw samples away. A lossy copy of a track the folder also holds
/// losslessly adds nothing but disk; the reverse is not true.
const LOSSLESS: &[&str] = &["flac", "wav", "aiff", "aif", "ape", "wv"];
const LOSSY: &[&str] = &["mp3", "m4a", "ogg", "opus"];

/// Which lossless copy to keep when a folder holds more than one, best first.
///
/// The legacy order (`cleanup.ts`), which was tuned on this library: FLAC is the same samples in half the space, so
/// an AIFF or WAV beside it is redundant. Formats absent from this list rank last, so a lossy file never outranks a
/// lossless one.
const KEEP_FORMAT_ORDER: &[&str] = &[".flac", ".ape", ".wv", ".aiff", ".aif", ".wav"];

/// Lower is better. An unknown extension ranks after every known one.
fn keep_rank(path: &Path) -> usize {
    let extension = format!(".{}", extension(path));
    KEEP_FORMAT_ORDER
        .iter()
        .position(|known| *known == extension)
        .unwrap_or(KEEP_FORMAT_ORDER.len())
}

/// A different rip of one performance, not two recordings. The legacy value: a WAV and a FLAC of the same take
/// differ by the encoder's padding; two takes differ by seconds to minutes.
const SAME_LENGTH_CROSS_FORMAT_SECS: u32 = 2;

/// Why a file is a deletion candidate. Reported per file so a deletion can be justified afterwards.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CopyReason {
    /// A lossy file whose track the folder also holds losslessly.
    LossyCopy,
    /// A lower-ranked lossless copy of a track the folder holds in a better format (`KEEP_FORMAT_ORDER`).
    WorseLossless,
}

impl CopyReason {
    /// The word the report uses.
    #[must_use]
    pub const fn label(self) -> &'static str {
        match self {
            CopyReason::LossyCopy => "lossy copy of a lossless track",
            CopyReason::WorseLossless => "lossless copy in a lower-ranked format",
        }
    }
}

/// One file the pass would delete, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize)]
pub struct CopyCandidate {
    pub path: PathBuf,
    /// The file worth keeping.
    pub kept: PathBuf,
    pub why: CopyReason,
}

/// A release folder on disk that holds audio but has no filed track in the store (skipped import, legacy rip, …).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OrphanFolder {
    pub folder: PathBuf,
    pub paths: Vec<PathBuf>,
}

/// A folder holding noticeably more files than the release's index knows about: the signature of the whole album
/// sitting there twice under two naming conventions. Reported, never acted on by name — the names do not pair.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ExtraCopyFolder {
    pub folder: PathBuf,
    pub indexed: usize,
    pub on_disk: usize,
    pub untracked: usize,
    /// Audio files in the folder that no track row claims (same set that tripped the threshold).
    pub untracked_paths: Vec<PathBuf>,
}

/// What one release folder's scan found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FolderScan {
    pub candidates: Vec<CopyCandidate>,
    /// Files on disk with no `tracks` row. The import never recorded files it did not move itself.
    pub untracked: Vec<PathBuf>,
    /// Set when the folder holds materially more files than the index knows.
    pub extra_copies: Option<ExtraCopyFolder>,
}

/// Names that are never music untracked findings (covers, partial downloads, share temp files).
#[must_use]
pub fn is_untracked_junk(name: &str) -> bool {
    if name.starts_with('.') {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    if lower.starts_with(".smbdelete") {
        return true;
    }
    if matches!(
        lower.as_str(),
        "cover.jpg" | "cover.jpeg" | "folder.jpg" | "folder.jpeg"
    ) {
        return true;
    }
    // Soulseek partials: `Track.flac.<token>` where token is an opaque suffix.
    let Some((stem, tail)) = lower.rsplit_once('.') else {
        return false;
    };
    if tail.len() >= 8
        && tail.chars().all(|ch| ch.is_ascii_alphanumeric())
        && stem.contains('.')
        && matches!(
            stem.rsplit_once('.').map(|(_, ext)| ext),
            Some("flac" | "mp3" | "wav" | "m4a")
        )
    {
        return true;
    }
    false
}

/// Whether a file name looks like an audio track the maintenance untracked lane should show.
#[must_use]
pub fn is_library_audio_name(name: &str) -> bool {
    if is_untracked_junk(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    let ext = lower.rsplit('.').next().unwrap_or_default();
    matches!(
        ext,
        "flac" | "mp3" | "wav" | "aiff" | "aif" | "m4a" | "ogg" | "opus" | "wv" | "ape"
    )
}

/// Classifies one release folder against the tracks the database knows.
///
/// The database is the starting point, not the whole picture: the legacy import only recorded files it moved itself,
/// so a rip that was already in the folder has no row and `duplicates` (which reads rows) cannot see it. This lists
/// the folder instead, and pairs what it finds by the extent and duration rules the legacy app tuned on this library.
///
/// Nothing is deleted here. A candidate is a claim, and both the report and the user stand between it and a deletion.
#[must_use]
pub fn scan_folder(fs: &dyn LibraryFs, folder: &Path, known: &[&FiledTrack]) -> FolderScan {
    let Ok(names) = fs.file_names_in(folder) else {
        return FolderScan::default();
    };
    let mut scan = FolderScan::default();

    let indexed: std::collections::HashSet<&str> =
        known.iter().map(|track| track_name(&track.path)).collect();
    let mut audio_untracked = 0usize;
    for name in &names {
        if indexed.contains(name.as_str()) {
            continue;
        }
        if !is_library_audio_name(name) {
            continue;
        }
        let path = folder.join(name);
        scan.untracked.push(path.clone());
        audio_untracked = audio_untracked.saturating_add(1);
        scan.candidates.extend(lossy_of_lossless(fs, &path, known));
    }

    if !indexed.is_empty() {
        let threshold = std::cmp::max(3, indexed.len().div_ceil(2));
        if audio_untracked >= threshold {
            scan.extra_copies = Some(ExtraCopyFolder {
                folder: folder.to_path_buf(),
                indexed: indexed.len(),
                on_disk: names.len(),
                untracked: audio_untracked,
                untracked_paths: scan.untracked.clone(),
            });
        }
    }
    scan
}

/// Top-level library folders that hold audio but no filed track points into them.
#[must_use]
pub fn orphan_folders<S: std::hash::BuildHasher>(
    fs: &dyn LibraryFs,
    library: &Path,
    known_folders: &std::collections::HashSet<PathBuf, S>,
) -> Vec<OrphanFolder> {
    let Ok(entries) = std::fs::read_dir(library) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let folder = entry.path();
        if known_folders.contains(&folder) {
            continue;
        }
        let Ok(files) = fs.file_names_in(&folder) else {
            continue;
        };
        let paths: Vec<PathBuf> = files
            .iter()
            .filter(|file| is_library_audio_name(file))
            .map(|file| folder.join(file))
            .collect();
        if paths.is_empty() {
            continue;
        }
        out.push(OrphanFolder { folder, paths });
    }
    out
}

fn track_name(path: &Path) -> &str {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
}

/// Whether `candidate` is a lossy file holding a track the folder also holds losslessly.
///
/// The extension pair alone is not enough: a peer can ship an MP3 of something else under a similar name. Both files
/// must have a readable duration that agree within [`SAME_LENGTH_CROSS_FORMAT_SECS`], which is the deliberate
/// difference from the legacy `verdictFor` (it trusts the extension pair before reading a duration).
fn lossy_of_lossless(
    fs: &dyn LibraryFs,
    candidate: &Path,
    known: &[&FiledTrack],
) -> Vec<CopyCandidate> {
    let _ = fs;
    let Some(candidate_secs) = duration(candidate) else {
        return Vec::new();
    };
    let candidate_ext = extension(candidate);
    let is_lossy = LOSSY.contains(&candidate_ext.as_str());
    let is_lossless = LOSSLESS.contains(&candidate_ext.as_str());
    if !is_lossy && !is_lossless {
        return Vec::new();
    }
    let candidate_rank = keep_rank(candidate);

    // The best copy of this same recording the folder holds in a *known* track, with its duration gap.
    let best = known
        .iter()
        .filter(|kept| {
            let kept_ext = extension(&kept.path);
            // A copy may only ever beat something better than itself. A lossy file is beaten by any lossless one; a
            // lossless file only by a strictly better-ranked lossless one, which is what stops two FLACs from
            // deleting each other.
            if is_lossy {
                LOSSLESS.contains(&kept_ext.as_str())
            } else {
                LOSSLESS.contains(&kept_ext.as_str()) && keep_rank(&kept.path) < candidate_rank
            }
        })
        // Duration alone is not evidence: two different tracks on one album can run the same length, and deleting on
        // that basis destroys audio. The names must agree first; duration only confirms.
        .filter(|kept| same_track_name(candidate, &kept.path))
        .filter_map(|kept| duration(&kept.path).map(|secs| (secs.abs_diff(candidate_secs), kept)))
        .filter(|(gap, _)| *gap <= SAME_LENGTH_CROSS_FORMAT_SECS)
        .min_by_key(|(gap, kept)| (*gap, keep_rank(&kept.path)));

    let Some((_, kept)) = best else {
        return Vec::new();
    };
    let why = if is_lossy {
        CopyReason::LossyCopy
    } else {
        CopyReason::WorseLossless
    };
    vec![CopyCandidate {
        path: candidate.to_path_buf(),
        kept: kept.path.clone(),
        why,
    }]
}

/// Whether two file names name the same track, ignoring the container's decorations.
///
/// This is the gate that stops a duration coincidence from deleting audio: two different songs on an album routinely
/// run the same length, and on this library 21 of 124 duration-only pairs were different tracks. The comparison drops
/// the extension, a leading track number, a peer's site tag, and a copy marker, then requires the remaining words to
/// agree; a performer credit some peers repeat in the name is tolerated because it is a prefix of the same title.
pub fn same_track_name(left: &Path, right: &Path) -> bool {
    let a = track_words(left);
    let b = track_words(right);
    if a.is_empty() || b.is_empty() {
        return false;
    }
    if a == b {
        return true;
    }
    // One name may carry a performer credit the other leaves out, and the credit can sit between the number and the
    // title ("06 - george & glen miller - easing" beside "1-06 Easing"). So a shared trailing run of words is the
    // same track. The run must be at least two words, and a lone shared word only counts when it is the whole short
    // name and long enough not to be an article.
    let (short, long) = if a.len() <= b.len() {
        (&a, &b)
    } else {
        (&b, &a)
    };
    let overlap = short
        .iter()
        .rev()
        .zip(long.iter().rev())
        .take_while(|(x, y)| x == y)
        .count();
    overlap >= 2 || (short.len() == 1 && overlap == 1 && short[0].len() >= 4)
}

/// The comparable words of a file stem: no extension, no leading track number, no copy marker, no site tag.
fn track_words(path: &Path) -> Vec<String> {
    let name = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_default();
    let cleaned = clean_file_name(&name);
    // Position prefixes come in several shapes (`01`, `1-06`, `1 01 -`, `A1`), so leading numbers and separators are
    // stripped repeatedly rather than once: `1-06 Easing` and `06 Easing` must compare equal.
    let mut title = cleaned.as_str();
    loop {
        let next = title
            .trim_start_matches(|c: char| c.is_ascii_digit())
            .trim_start_matches([' ', '-', '.', '_']);
        if next.len() == title.len() {
            break;
        }
        title = next;
    }
    title
        .split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        // A peer appends a download hash to its names (`...-hold that groove-5586de32`); it is not a word of the
        // title, and it sits last, which is exactly where the trailing compare looks.
        .filter(|word| !is_hash_token(word))
        .collect()
}

/// A long run of letters and digits with no meaning as a title word: a download id, not a name.
fn is_hash_token(word: &str) -> bool {
    word.len() >= 8
        && word.chars().any(|c| c.is_ascii_digit())
        && word.chars().any(|c| c.is_ascii_alphabetic())
}

fn duration(path: &Path) -> Option<u32> {
    read_audio(path).and_then(|truth| truth.duration_secs)
}

fn extension(path: &Path) -> String {
    path.extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase()
}

/// Rewrites every filed path from `from` to `to`. The files are assumed already moved; this makes the store agree.
/// Returns how many rows changed.
pub fn rewrite_paths(conn: &Connection, from: &Path, to: &Path) -> Result<u32, StoreError> {
    // An empty root matches every path, and an empty replacement makes every one of them relative: refuse both
    // rather than rewrite the whole library into nonsense.
    if from.as_os_str().is_empty() || to.as_os_str().is_empty() {
        return Ok(0);
    }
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

/// How many filed paths sit under `from`: what repointing it would rewrite. Read-only, so the page can say the
/// number before the button is live.
pub fn repoint_count(conn: &Connection, from: &Path) -> Result<u32, StoreError> {
    if from.as_os_str().is_empty() {
        return Ok(0);
    }
    let mut statement =
        conn.prepare("SELECT filed_path FROM tracks WHERE filed_path IS NOT NULL")?;
    let paths = statement.query_map([], |row| row.get::<_, String>(0))?;
    let mut count = 0_u32;
    for path in paths {
        if Path::new(&path?).starts_with(from) {
            count = count.saturating_add(1);
        }
    }
    Ok(count)
}

/// Every filed path rewritten to sit under `from`'s replacement: what repointing the root does to the store.
#[must_use]
pub fn repointed(path: &Path, from: &Path, to: &Path) -> Option<PathBuf> {
    path.strip_prefix(from).ok().map(|rest| to.join(rest))
}

/// The tracks each release still calls `missing`, as `(position, title)`, so the report can check whether the folder
/// actually holds a file for them. A track the user does not want is not a gap, so only wanted ones are listed.
pub fn missing_tracks_by_release(
    conn: &Connection,
) -> Result<std::collections::HashMap<ReleaseId, Vec<(String, String)>>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT release_id, position, title FROM tracks
         WHERE outcome = 'missing' AND wanted = 1
         ORDER BY release_id, ordinal",
    )?;
    let rows = statement.query_map([], |row| {
        Ok((
            ReleaseId(row.get::<_, i64>(0)?),
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
        ))
    })?;
    let mut map: std::collections::HashMap<ReleaseId, Vec<(String, String)>> =
        std::collections::HashMap::new();
    for row in rows {
        let (release, position, title) = row?;
        map.entry(release).or_default().push((position, title));
    }
    Ok(map)
}

/// What an apply pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Applied {
    pub tagged: u32,
    /// Files that already said exactly what the patch wants, so nothing was written.
    pub unchanged: u32,
    pub deleted: u32,
    /// Paths removed in this pass (for the append-only delete log / Rekordbox).
    pub deleted_paths: Vec<PathBuf>,
    /// The user stopped the pass before it finished.
    pub canceled: bool,
    /// `(path, size)` for each file the write succeeded on, so the store can remember the file is tagged.
    pub tagged_files: Vec<(PathBuf, i64)>,
    /// Failures, so one file does not stop the rest. A file that failed is still there.
    pub failed: Vec<String>,
}

/// Live counts while [`apply_all`] walks files — for a determinate progress bar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ApplyPhase {
    Retag,
    Delete,
}

/// One tick of an apply pass: `done`/`total` are within the current [`ApplyPhase`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ApplyProgress {
    pub phase: ApplyPhase,
    pub done: u32,
    pub total: u32,
}

/// One worker's result for one file, so the concurrent tag loop can be summed after every thread has joined.
/// The size a later pass compares against to know the file is untouched since this app last wrote it.
fn size_of(path: &Path) -> Option<i64> {
    std::fs::metadata(path)
        .ok()
        .and_then(|meta| i64::try_from(meta.len()).ok())
}

enum TagOutcome {
    Wrote {
        path: PathBuf,
        /// The size the write left, or `None` when it could not be read back.
        size: Option<i64>,
    },
    /// The file already said everything the patch wants. It is still reported with its size, so the store can record
    /// it as tagged and a later pass skips reading it too.
    Unchanged {
        path: PathBuf,
        size: Option<i64>,
    },
    Failed(String),
}

/// Runs the report through the filesystem: tag, then delete.
///
/// `listed` is the set of paths the dry run reported for deletion. It is the authority: a candidate the report did
/// not name is refused here even if the scan still finds it, so a folder that changed between the two runs cannot
/// cause a silent deletion.
pub fn apply_all<S: std::hash::BuildHasher>(
    fs: &dyn LibraryFs,
    tagger: &dyn crate::library::TagWriter,
    plans: &[(&FiledTrack, Plan)],
    candidates: &[CopyCandidate],
    listed: &std::collections::HashSet<PathBuf, S>,
    canceled: Option<&std::sync::atomic::AtomicBool>,
    on_progress: Option<&(dyn Fn(ApplyProgress) + Sync)>,
) -> Applied {
    let mut applied = Applied::default();
    let report = |phase: ApplyPhase, done: u32, total: u32| {
        if let Some(on_progress) = on_progress {
            on_progress(ApplyProgress { phase, done, total });
        }
    };

    // Tags are written concurrently: each one is a read-modify-write on a network share, and doing them one at a time
    // reached two folders in an hour. Each worker owns a slice of the plan list and reports what it wrote, so the
    // counts are summed here rather than locked per file.
    let tagged: Vec<TagOutcome> = if plans.is_empty() {
        Vec::new()
    } else {
        let next = std::sync::atomic::AtomicUsize::new(0);
        let finished = std::sync::atomic::AtomicUsize::new(0);
        let tag_total = u32::try_from(plans.len()).unwrap_or(u32::MAX);
        std::thread::scope(|scope| {
            let mut handles = Vec::new();
            for _ in 0..crate::library::report::FILE_CONCURRENCY.min(plans.len()) {
                let next = &next;
                let finished = &finished;
                handles.push(scope.spawn(move || {
                    let mut mine: Vec<TagOutcome> = Vec::new();
                    loop {
                        if canceled
                            .is_some_and(|flag| flag.load(std::sync::atomic::Ordering::Relaxed))
                        {
                            break;
                        }
                        let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        let Some((track, _)) = plans.get(index) else {
                            break;
                        };
                        let patch = crate::library::patch_for_track(
                            &track.artist,
                            &track.album,
                            &catalog_of(track),
                            &track.position,
                            &track.title,
                        );
                        // Reading a file is cheap; rewriting it is a read-modify-write of the whole thing. A file that
                        // already says what the patch wants is left alone, which is what makes a second run cost
                        // minutes instead of hours, and what keeps a re-run from touching 7,000 files to change
                        // nothing.
                        let already_correct = crate::library::report::tag_snapshot(&track.path)
                            .is_some_and(|current| {
                                crate::library::report::tag_change(
                                    track.path.clone(),
                                    &current,
                                    &patch,
                                )
                                .is_none()
                            });
                        let outcome = if already_correct {
                            let size = size_of(&track.path);
                            TagOutcome::Unchanged {
                                path: track.path.clone(),
                                size,
                            }
                        } else {
                            match tagger.apply(&track.path, &patch) {
                                Ok(()) => {
                                    let size = size_of(&track.path);
                                    TagOutcome::Wrote {
                                        path: track.path.clone(),
                                        size,
                                    }
                                }
                                Err(error) => TagOutcome::Failed(format!(
                                    "tag {}: {error}",
                                    track.path.display()
                                )),
                            }
                        };
                        mine.push(outcome);
                        let done = finished.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1;
                        report(
                            ApplyPhase::Retag,
                            u32::try_from(done).unwrap_or(u32::MAX),
                            tag_total,
                        );
                    }
                    mine
                }));
            }
            handles
                .into_iter()
                .flat_map(|handle| handle.join().unwrap_or_default())
                .collect()
        })
    };
    for outcome in tagged {
        match outcome {
            TagOutcome::Wrote { path, size } => {
                applied.tagged = applied.tagged.saturating_add(1);
                // Record what the write left, so a later pass can skip reading this file until its size changes.
                if let Some(size) = size {
                    applied.tagged_files.push((path, size));
                }
            }
            TagOutcome::Unchanged { path, size } => {
                applied.unchanged = applied.unchanged.saturating_add(1);
                // Already correct, so it is tagged in the store's terms too: the next pass skips it by size.
                if let Some(size) = size {
                    applied.tagged_files.push((path, size));
                }
            }
            TagOutcome::Failed(message) => applied.failed.push(message),
        }
    }

    if canceled.is_some_and(|flag| flag.load(std::sync::atomic::Ordering::Relaxed)) {
        applied.canceled = true;
        return applied;
    }

    let delete_total = u32::try_from(candidates.len()).unwrap_or(u32::MAX);
    for (index, candidate) in candidates.iter().enumerate() {
        if canceled.is_some_and(|flag| flag.load(std::sync::atomic::Ordering::Relaxed)) {
            applied.canceled = true;
            return applied;
        }
        if !listed.contains(&candidate.path) {
            applied.failed.push(format!(
                "refused to delete {}: the report does not list it",
                candidate.path.display()
            ));
            report(
                ApplyPhase::Delete,
                u32::try_from(index + 1).unwrap_or(u32::MAX),
                delete_total,
            );
            continue;
        }
        match fs.remove_file(&candidate.path) {
            Ok(()) => {
                applied.deleted = applied.deleted.saturating_add(1);
                applied.deleted_paths.push(candidate.path.clone());
            }
            Err(error) => applied
                .failed
                .push(format!("delete {}: {error}", candidate.path.display())),
        }
        report(
            ApplyPhase::Delete,
            u32::try_from(index + 1).unwrap_or(u32::MAX),
            delete_total,
        );
    }

    applied
}

/// Brings `tracks` rows back in line with the files after an apply pass: a deleted duplicate's row points at the file
/// that survived it, and a tagged file remembers when and at what size. A row whose `filed_path` no longer resolves
/// is left for the caller to report; nothing is invented.
pub fn settle_rows(
    conn: &Connection,
    deleted: &[CopyCandidate],
    tagged: &[(PathBuf, i64)],
    now: i64,
) -> Result<u32, StoreError> {
    let mut changed = 0_u32;
    for (path, size) in tagged {
        let rows = conn.execute(
            "UPDATE tracks SET tagged_at = ?1, tagged_size = ?2 WHERE filed_path = ?3",
            rusqlite::params![now, size, path.to_string_lossy().into_owned()],
        )?;
        changed = changed.saturating_add(u32::try_from(rows).unwrap_or(u32::MAX));
    }
    for candidate in deleted {
        let rows = conn.execute(
            "UPDATE tracks SET filed_path = ?1 WHERE filed_path = ?2",
            rusqlite::params![
                candidate.kept.to_string_lossy().into_owned(),
                candidate.path.to_string_lossy().into_owned()
            ],
        )?;
        changed = changed.saturating_add(u32::try_from(rows).unwrap_or(u32::MAX));
    }
    Ok(changed)
}

/// The release catalog a `FiledTrack` row already carries, so the patch stays described in one place.
pub fn catalog_of(track: &FiledTrack) -> domain::Catalog {
    domain::Catalog {
        artist: track.artist.clone(),
        title: track.album.clone(),
        year: track.year,
        genres: track.genres.clone(),
        styles: track.styles.clone(),
        label: track.label.clone(),
        catalog_number: track.catalog_number.clone(),
        ..domain::Catalog::default()
    }
}

impl crate::App {
    /// Brings the store in line with files an apply pass deleted (KTD11). One writer call, after the files have
    /// settled, so no row points at a file that is gone.
    pub async fn settle_library_rows(
        &self,
        deleted: Vec<CopyCandidate>,
        tagged: Vec<(PathBuf, i64)>,
    ) -> Result<u32, StoreError> {
        let now = self.clock().now().0;
        self.writer()
            .call(move |conn| settle_rows(conn, &deleted, &tagged, now))
            .await
            .map_err(StoreError::from)?
    }

    /// How many filed paths a repoint would rewrite: the preview the Folders page shows before the button is live.
    pub async fn repoint_count(&self, from: &Path) -> Result<u32, StoreError> {
        let from = from.to_path_buf();
        self.read(move |conn| repoint_count(conn, &from)).await
    }

    /// Rewrites every filed path from one library root to another (14.3). The user moved the folder; this makes the
    /// store say so.
    ///
    /// One writer call after the filesystem work, like `settle_library_rows`: the store is the last thing to change.
    pub async fn repoint_library_root(&self, from: &Path, to: &Path) -> Result<u32, StoreError> {
        let from = from.to_path_buf();
        let to = to.to_path_buf();
        self.writer()
            .call(move |conn| rewrite_paths(conn, &from, &to))
            .await
            .map_err(StoreError::from)?
    }
}
