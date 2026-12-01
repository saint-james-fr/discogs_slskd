//! Free space on download and library roots (`disk-guard.ts`). The production probe is `StdVolumeSpace` (statfs);
//! tests use the fakes in `dss-testkit`.

use std::fmt::Debug;
use std::path::Path;
use std::sync::Arc;

pub const GB_BYTES: u64 = 1024_u64.pow(3);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VolumeBytes {
    pub free: u64,
    pub total: u64,
}

/// Answers `statfs`-style questions without blocking the job runner in tests.
pub trait VolumeSpace: Send + Sync + Debug {
    fn space_at(&self, path: &Path) -> Option<VolumeBytes>;
}

/// Unknown space is not treated as short (same as today's `statfs` miss).
#[derive(Debug, Default, Clone, Copy)]
pub struct UnknownVolumeSpace;

impl VolumeSpace for UnknownVolumeSpace {
    fn space_at(&self, _path: &Path) -> Option<VolumeBytes> {
        None
    }
}

pub type SharedVolumeSpace = Arc<dyn VolumeSpace>;

/// Production probe: `statfs` on the volume holding each path.
#[derive(Debug, Default, Clone, Copy)]
pub struct StdVolumeSpace;

impl VolumeSpace for StdVolumeSpace {
    fn space_at(&self, path: &Path) -> Option<VolumeBytes> {
        fs2::statvfs(path).ok().map(|stat| VolumeBytes {
            free: stat.available_space(),
            total: stat.total_space(),
        })
    }
}

pub fn default_volume_space() -> SharedVolumeSpace {
    Arc::new(StdVolumeSpace)
}
