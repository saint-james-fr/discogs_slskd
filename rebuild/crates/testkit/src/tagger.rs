//! Records tag patches applied during filing tests.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use dss_core::library::{TagPatch, TagWriter};

#[derive(Debug, Default)]
pub struct FakeTagger {
    applied: Mutex<Vec<(PathBuf, TagPatch)>>,
}

impl FakeTagger {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn applied(&self) -> Vec<(PathBuf, TagPatch)> {
        self.applied
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }
}

impl TagWriter for FakeTagger {
    fn fill_empty(&self, path: &Path, patch: &TagPatch) -> Result<(), std::io::Error> {
        self.applied
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push((path.to_path_buf(), patch.clone()));
        Ok(())
    }
}

pub(crate) fn shared_tagger(tagger: Arc<FakeTagger>) -> dss_core::library::SharedTagWriter {
    tagger
}
