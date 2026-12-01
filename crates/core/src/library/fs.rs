//! Filesystem port for library filing (P9/P10). Production uses the OS; tests swap in fakes.

use std::fmt::Debug;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum LibraryError {
    #[error("library I/O failed")]
    Io(#[from] io::Error),
    #[error("folders are not configured")]
    NoFolders,
    #[error("release {0:?} not found")]
    UnknownRelease(domain::ReleaseId),
    #[error("track {0:?} not found on release")]
    UnknownTrack(domain::Position),
    /// Row S2's download half: the bytes that arrived contradict the quality they claim, so the file is not filed.
    #[error("the downloaded file is too small for the length it claims")]
    SizeCheckFailed,
    /// slskd reported the transfer finished but its file is not in the downloads folder. Never substitute a
    /// placeholder: that used to be filed as a 30-byte track and handed to ffmpeg, which cannot read it.
    #[error("the finished download is not in the downloads folder yet")]
    DownloadMissing,
}

/// Minimal surface for filing: existence, listing, mkdir, write, rename with cross-volume copy, and removal for the
/// cleanup pass.
pub trait LibraryFs: Send + Sync + Debug {
    fn exists(&self, path: &Path) -> bool;
    fn file_names_in(&self, folder: &Path) -> Result<Vec<String>, io::Error>;
    fn create_dir_all(&self, folder: &Path) -> Result<(), io::Error>;
    fn write_bytes(&self, path: &Path, data: &[u8]) -> Result<(), io::Error>;
    fn rename(&self, from: &Path, to: &Path) -> Result<(), io::Error>;
    /// Deletes one file. The cleanup pass is the only caller; it never deletes without a report that listed the file.
    fn remove_file(&self, path: &Path) -> Result<(), io::Error>;
}

#[derive(Debug, Default, Clone, Copy)]
pub struct StdLibraryFs;

#[expect(
    clippy::disallowed_methods,
    reason = "StdLibraryFs is the production filesystem port for library filing"
)]
impl LibraryFs for StdLibraryFs {
    fn exists(&self, path: &Path) -> bool {
        path.exists()
    }

    fn file_names_in(&self, folder: &Path) -> Result<Vec<String>, io::Error> {
        let mut names = Vec::new();
        for entry in std::fs::read_dir(folder)? {
            let entry = entry?;
            if entry.file_type()?.is_file() {
                names.push(entry.file_name().to_string_lossy().into_owned());
            }
        }
        Ok(names)
    }

    fn create_dir_all(&self, folder: &Path) -> Result<(), io::Error> {
        std::fs::create_dir_all(folder)
    }

    fn write_bytes(&self, path: &Path, data: &[u8]) -> Result<(), io::Error> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let partial = partial_path(path);
        std::fs::write(&partial, data)?;
        std::fs::rename(&partial, path)
    }

    fn rename(&self, from: &Path, to: &Path) -> Result<(), io::Error> {
        if let Some(parent) = to.parent() {
            std::fs::create_dir_all(parent)?;
        }
        match std::fs::rename(from, to) {
            Ok(()) => Ok(()),
            Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
                std::fs::copy(from, to)?;
                std::fs::remove_file(from)?;
                Ok(())
            }
            Err(error) => Err(error),
        }
    }

    fn remove_file(&self, path: &Path) -> Result<(), io::Error> {
        std::fs::remove_file(path)
    }
}

pub type SharedLibraryFs = Arc<dyn LibraryFs>;

/// Placeholder bytes when slskd left nothing in incomplete (fakes and early wiring).
/// Writes a text file the app owns outside the library (the diagnostics bundle). Here rather than at the call site
/// because the app keeps every file write in `core::library`, and the shell is not allowed to write files.
#[expect(
    clippy::disallowed_methods,
    reason = "core::library is where the app's file writes live; this one writes a file the app owns"
)]
pub fn write_text_file(path: &Path, text: &str) -> Result<(), LibraryError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, text)?;
    Ok(())
}

pub fn base_name(remote_path: &str) -> &str {
    remote_path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(remote_path)
}

fn partial_path(dest: &Path) -> PathBuf {
    let file_name = dest
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("partial");
    dest.with_file_name(format!(".{file_name}.part"))
}

pub fn staging_path(
    incomplete: &Path,
    transfer: &domain::TransferId,
    remote_path: &str,
) -> PathBuf {
    let base = base_name(remote_path);
    incomplete.join(format!("{}-{}", transfer.0.replace(':', "_"), base))
}
