//! Whether configured folder roots are reachable (NAS unmount, VPN drop).

mod reachable;

use std::fmt::Debug;
use std::sync::{Arc, Mutex, PoisonError};

pub use reachable::folders_listable;

/// Can the app read downloads, incomplete and library roots?
pub trait Volumes: Send + Sync + Debug {
    fn readable(&self) -> bool;
}

/// Production default until a real probe is wired (M3-U2).
#[derive(Debug, Default, Clone, Copy)]
pub struct AlwaysReadable;

impl Volumes for AlwaysReadable {
    fn readable(&self) -> bool {
        true
    }
}

/// Tests flip readability without touching the filesystem.
#[derive(Debug, Default)]
pub struct FakeVolumes {
    readable: Mutex<bool>,
}

impl FakeVolumes {
    pub fn new() -> Self {
        Self {
            readable: Mutex::new(true),
        }
    }

    pub fn set_readable(&self, readable: bool) {
        *self.readable.lock().unwrap_or_else(PoisonError::into_inner) = readable;
    }
}

impl Volumes for FakeVolumes {
    fn readable(&self) -> bool {
        *self.readable.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

pub type SharedVolumes = Arc<dyn Volumes>;

#[derive(Debug, thiserror::Error)]
#[error("library folders are unreadable")]
pub struct VolumeOffline;
