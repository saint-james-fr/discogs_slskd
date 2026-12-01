//! In-memory filesystem and volume space for scenario tests.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use dss_core::library::{GB_BYTES, LibraryFs, VolumeBytes, VolumeSpace};

#[derive(Debug)]
pub struct FakeLibraryFs {
    files: Mutex<HashMap<PathBuf, Vec<u8>>>,
    space: Mutex<HashMap<PathBuf, VolumeBytes>>,
}

impl Default for FakeLibraryFs {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeLibraryFs {
    pub fn new() -> Self {
        Self {
            files: Mutex::default(),
            space: Mutex::default(),
        }
    }

    pub fn set_volume_space(&self, root: &Path, free_bytes: u64) {
        self.space
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(
                root.to_path_buf(),
                VolumeBytes {
                    free: free_bytes,
                    total: 1_000 * GB_BYTES,
                },
            );
    }

    pub fn written_paths(&self) -> Vec<PathBuf> {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .keys()
            .cloned()
            .collect()
    }

    pub fn paths_under(&self, root: &Path) -> Vec<PathBuf> {
        self.written_paths()
            .into_iter()
            .filter(|path| path.starts_with(root))
            .collect()
    }
}

impl LibraryFs for FakeLibraryFs {
    fn exists(&self, path: &Path) -> bool {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .contains_key(path)
    }

    fn file_names_in(&self, folder: &Path) -> Result<Vec<String>, io::Error> {
        let files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(files
            .keys()
            .filter(|path| path.parent() == Some(folder))
            .filter_map(|path| path.file_name())
            .map(|name| name.to_string_lossy().into_owned())
            .collect())
    }

    fn create_dir_all(&self, _folder: &Path) -> Result<(), io::Error> {
        Ok(())
    }

    fn write_bytes(&self, path: &Path, data: &[u8]) -> Result<(), io::Error> {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(path.to_path_buf(), data.to_vec());
        Ok(())
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), io::Error> {
        let mut files = self.files.lock().unwrap_or_else(PoisonError::into_inner);
        let data = files
            .remove(from)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "source missing"))?;
        files.insert(to.to_path_buf(), data);
        Ok(())
    }

    fn remove_file(&self, path: &Path) -> Result<(), io::Error> {
        self.files
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(path)
            .map(|_| ())
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "file missing"))
    }
}

impl VolumeSpace for FakeLibraryFs {
    fn space_at(&self, path: &Path) -> Option<VolumeBytes> {
        let space = self.space.lock().unwrap_or_else(PoisonError::into_inner);
        if let Some(bytes) = space.get(path) {
            return Some(*bytes);
        }
        space
            .iter()
            .find(|(root, _)| path.starts_with(root.as_path()))
            .map(|(_, bytes)| *bytes)
    }
}

fn shared_library(fs: Arc<FakeLibraryFs>) -> dss_core::library::SharedLibraryFs {
    fs
}

fn shared_volume_space(fs: Arc<FakeLibraryFs>) -> dss_core::library::SharedVolumeSpace {
    fs
}

pub(crate) fn shared_library_fs(
    fs: Arc<FakeLibraryFs>,
) -> (
    dss_core::library::SharedLibraryFs,
    dss_core::library::SharedVolumeSpace,
) {
    (shared_library(Arc::clone(&fs)), shared_volume_space(fs))
}
