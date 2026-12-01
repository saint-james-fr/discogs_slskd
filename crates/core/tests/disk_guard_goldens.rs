//! Port of today's `disk-guard.test.ts` thresholds (M3-U2).

use std::path::PathBuf;

use dss_core::library::{
    GB_BYTES, VolumeBytes, VolumeSpace, default_volume_space, format_gb, read_disk_space,
    require_free_space,
};
use dss_core::settings::{DiskSpace, Folders};

#[derive(Debug, Default)]
struct Reader {
    downloads: Option<u64>,
    library: Option<u64>,
}

impl VolumeSpace for Reader {
    fn space_at(&self, path: &std::path::Path) -> Option<VolumeBytes> {
        let key = if path.to_string_lossy().contains("library") {
            self.library
        } else {
            self.downloads
        };
        key.map(|free| VolumeBytes {
            free,
            total: 1_000 * GB_BYTES,
        })
    }
}

fn folders() -> Folders {
    Folders {
        downloads: PathBuf::from("/tmp/downloads"),
        incomplete: PathBuf::from("/tmp/incomplete"),
        library: PathBuf::from("/tmp/library"),
    }
}

#[test]
fn default_guard_is_enabled_at_50_gb() {
    assert_eq!(
        DiskSpace::default(),
        DiskSpace {
            enabled: true,
            min_free_gb: 50,
        }
    );
}

#[test]
fn short_volume_makes_report_not_ok() {
    let guard = DiskSpace::default();
    let reader = Reader {
        downloads: Some(40 * GB_BYTES),
        library: Some(200 * GB_BYTES),
    };
    let report = read_disk_space(guard, &folders(), &reader);
    assert!(!report.ok);
    assert!(require_free_space(guard, &folders(), &reader).is_err());
}

#[test]
fn disabled_guard_passes_even_when_short() {
    let guard = DiskSpace {
        enabled: false,
        min_free_gb: 50,
    };
    let reader = Reader {
        downloads: Some(1),
        library: Some(1),
    };
    assert!(read_disk_space(guard, &folders(), &reader).ok);
}

#[test]
fn unknown_space_is_not_short() {
    let report = read_disk_space(
        DiskSpace::default(),
        &folders(),
        default_volume_space().as_ref(),
    );
    assert!(report.ok);
}

#[test]
fn format_gb_rounds_whole_gigabytes() {
    assert_eq!(format_gb(50 * GB_BYTES), "50 GB");
    assert_eq!(format_gb(GB_BYTES / 2), "0.5 GB");
}
