//! Port of `readDiskSpace` / `requireFreeSpace` (today's `disk-guard.ts`).

use crate::settings::{DiskSpace, Folders};

use super::space::{GB_BYTES, VolumeSpace};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VolumeReport {
    pub label: &'static str,
    pub path: String,
    pub free_bytes: Option<u64>,
    pub total_bytes: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DiskSpaceReport {
    pub enabled: bool,
    pub min_free_gb: u32,
    pub required_bytes: u64,
    pub volumes: Vec<VolumeReport>,
    pub ok: bool,
}

impl DiskSpace {
    pub fn required_bytes(self) -> u64 {
        u64::from(self.min_free_gb) * GB_BYTES
    }
}

pub fn format_gb(bytes: u64) -> String {
    if bytes >= GB_BYTES {
        format!("{} GB", bytes / GB_BYTES)
    } else {
        let tenths = bytes.saturating_mul(10) / GB_BYTES;
        format!("{}.{1} GB", tenths / 10, tenths % 10)
    }
}

pub fn read_disk_space(
    guard: DiskSpace,
    folders: &Folders,
    space: &dyn VolumeSpace,
) -> DiskSpaceReport {
    let required_bytes = guard.required_bytes();
    let volumes: Vec<VolumeReport> = [
        ("Downloads", folders.downloads.as_path()),
        ("Library", folders.library.as_path()),
    ]
    .into_iter()
    .map(|(label, path): (&str, &std::path::Path)| {
        let measured = space.space_at(path);
        VolumeReport {
            label,
            path: path.to_string_lossy().into_owned(),
            free_bytes: measured.map(|volume| volume.free),
            total_bytes: measured.map(|volume| volume.total),
        }
    })
    .collect();
    let short = volumes
        .iter()
        .filter_map(|volume| volume.free_bytes)
        .any(|free| free < required_bytes);
    DiskSpaceReport {
        enabled: guard.enabled,
        min_free_gb: guard.min_free_gb,
        required_bytes,
        ok: !guard.enabled || !short,
        volumes,
    }
}

#[derive(Debug, thiserror::Error)]
#[error("not enough free disk space")]
pub struct DiskSpaceShort;

pub fn require_free_space(
    guard: DiskSpace,
    folders: &Folders,
    space: &dyn VolumeSpace,
) -> Result<(), DiskSpaceShort> {
    if read_disk_space(guard, folders, space).ok {
        Ok(())
    } else {
        Err(DiskSpaceShort)
    }
}
