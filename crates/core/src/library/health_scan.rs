//! Row-level library health from filed tracks and declared missing paths (folder audit + scan).
//!
//! Used by maintenance scan; DTO mapping stays in `dss-api`.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::hash::BuildHasher;
use std::path::{Path, PathBuf};

use domain::ReleaseId;

use super::audit::AuditReport;
use super::audit::audit_from_disk;
use super::fs::StdLibraryFs;
use super::report::MissingButPresent;
use super::report::missing_but_present;
use super::tools::{
    Duplicates, ExtraCopyFolder, FiledTrack, OrphanFolder, album_folder, duplicates,
    orphan_folders, scan_folder,
};

pub type HealthScanParts = (
    AuditReport,
    Vec<MissingButPresent>,
    Vec<(ReleaseId, PathBuf, PathBuf)>,
    Vec<(ReleaseId, ExtraCopyFolder)>,
    Vec<Duplicates>,
    Vec<OrphanFolder>,
);

/// Audit every filed track, then scan each album folder for untracked files, extra copies, and duplicates.
pub fn health_scan_parts<S: BuildHasher>(
    tracks: &[FiledTrack],
    missing: &HashMap<ReleaseId, Vec<(String, String)>, S>,
    library_root: Option<&Path>,
) -> HealthScanParts {
    let report = audit_from_disk(tracks);
    let duplicate_groups = duplicates(tracks);
    let mut by_folder: BTreeMap<PathBuf, Vec<&FiledTrack>> = BTreeMap::new();
    for track in tracks {
        by_folder
            .entry(album_folder(track))
            .or_default()
            .push(track);
    }
    let known_folders: HashSet<PathBuf> = by_folder.keys().cloned().collect();
    let mut missing_on_disk = Vec::new();
    let mut untracked = Vec::new();
    let mut extra_copies = Vec::new();
    for (folder, known) in by_folder {
        let Some(release) = known.first().map(|track| track.release) else {
            continue;
        };
        let scan = scan_folder(&StdLibraryFs, &folder, &known);
        let declared = missing.get(&release).cloned().unwrap_or_default();
        let names: Vec<String> = scan
            .untracked
            .iter()
            .filter_map(|path| path.file_name())
            .map(|name| name.to_string_lossy().into_owned())
            .collect();
        let present = missing_but_present(release, &folder, &declared, &names);
        let matched: HashSet<PathBuf> = present.iter().map(|entry| entry.path.clone()).collect();
        missing_on_disk.extend(present);
        for path in scan.untracked {
            if matched.contains(&path) {
                continue;
            }
            untracked.push((release, folder.clone(), path));
        }
        if let Some(extra) = scan.extra_copies {
            extra_copies.push((release, extra));
        }
    }
    let orphans = library_root
        .map(|root| orphan_folders(&StdLibraryFs, root, &known_folders))
        .unwrap_or_default();
    (
        report,
        missing_on_disk,
        untracked,
        extra_copies,
        duplicate_groups,
        orphans,
    )
}
