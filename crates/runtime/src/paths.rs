//! What a shell hands the command layer: where the store, the log and the old app's data live.
//!
//! The desktop app and the daemon resolve these once, at startup, and manage them as state. Nothing below this
//! module asks a window manager for a path, which is what lets the same command bodies run in both shells.

use std::path::{Path, PathBuf};

use crate::Posture;

/// The log file the diagnostics bundle reads. The daemon rotates it daily (`darksoulseek.<date>.log`); the desktop
/// writes the plain name.
pub const LOG_FILE: &str = "darksoulseek.log";

/// The folder the old Node app kept its data in, beside this app's data directory.
const LEGACY_FOLDER: &str = "darksoulseek";
const LEGACY_DB: &str = "app.db";
const DB: &str = "app.db";

/// The paths a shell resolves once and every command reads.
///
/// `legacy_db` is `None` for a posture that cannot sensibly import the old desktop app: the daemon has no idea
/// where a user's old `Application Support` folder is, and guessing would be worse than saying no.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    data_dir: PathBuf,
    legacy_db: Option<PathBuf>,
    posture: Posture,
}

impl Paths {
    /// The desktop app: the platform's data dir, and the old app's database beside it.
    #[must_use]
    pub fn desktop(data_dir: impl Into<PathBuf>) -> Self {
        let data_dir = data_dir.into();
        let legacy_db = data_dir
            .parent()
            .map(|parent| parent.join(LEGACY_FOLDER).join(LEGACY_DB));
        Self {
            data_dir,
            legacy_db,
            posture: Posture::Desktop,
        }
    }

    /// The daemon: an explicit data dir, and no legacy import.
    #[must_use]
    pub fn daemon(data_dir: impl Into<PathBuf>) -> Self {
        Self {
            data_dir: data_dir.into(),
            legacy_db: None,
            posture: Posture::Daemon,
        }
    }

    /// Which installation these paths belong to. The two never share a store, and some settings only make sense in
    /// one of them (the daemon has no bundled engine and no legacy import).
    #[must_use]
    pub fn posture(&self) -> Posture {
        self.posture
    }

    #[must_use]
    pub fn is_daemon(&self) -> bool {
        self.posture == Posture::Daemon
    }

    #[must_use]
    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// The old app's database, when this posture may import from it.
    #[must_use]
    pub fn legacy_db(&self) -> Option<&Path> {
        self.legacy_db.as_deref()
    }

    #[must_use]
    pub fn db(&self) -> PathBuf {
        self.data_dir.join(DB)
    }

    /// The live log: the newest rotated file when the shell rotates (the daemon), the plain name otherwise.
    #[must_use]
    pub fn log(&self) -> PathBuf {
        let newest = std::fs::read_dir(&self.data_dir)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| is_log(path))
            .max_by_key(|path| {
                std::fs::metadata(path)
                    .and_then(|meta| meta.modified())
                    .ok()
            });
        newest.unwrap_or_else(|| self.data_dir.join(LOG_FILE))
    }
}

fn is_log(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return false;
    };
    name.starts_with("darksoulseek")
        && path
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("log"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_desktop_looks_for_the_old_app_beside_its_own_data() {
        let paths = Paths::desktop("/home/u/Library/Application Support/com.darksoulseek.rebuild");

        assert_eq!(
            paths.legacy_db(),
            Some(Path::new(
                "/home/u/Library/Application Support/darksoulseek/app.db"
            ))
        );
    }

    #[expect(
        clippy::disallowed_methods,
        reason = "the test writes the log files a shell would have written"
    )]
    #[test]
    fn the_live_log_is_the_newest_rotated_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("darksoulseek.2026-11-30.log"), "old").unwrap();
        std::fs::write(dir.path().join("darksoulseek.2026-12-01.log"), "new").unwrap();
        std::fs::write(dir.path().join("other.log"), "not ours").unwrap();

        let paths = Paths::daemon(dir.path());
        assert_eq!(
            paths.log().file_name().unwrap(),
            "darksoulseek.2026-12-01.log"
        );
    }

    #[test]
    fn the_daemon_has_no_legacy_app_to_import() {
        let paths = Paths::daemon("/var/lib/darksoulseek");

        assert_eq!(
            paths.legacy_db(),
            None,
            "a server cannot guess a user's old folder"
        );
        assert_eq!(paths.db(), Path::new("/var/lib/darksoulseek/app.db"));
        assert_eq!(
            paths.log(),
            Path::new("/var/lib/darksoulseek/darksoulseek.log")
        );
    }
}
