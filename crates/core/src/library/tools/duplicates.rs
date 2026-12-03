use std::collections::BTreeMap;
use std::path::PathBuf;

use domain::search::{is_credited_variant, library_stem};
use domain::{FileId, ReleaseId};

use super::FiledTrack;
use crate::library::read_audio;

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
