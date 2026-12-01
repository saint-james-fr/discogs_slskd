//! Which kind of installation owns a data directory, and for as long as someone is using it.
//!
//! The desktop app and the daemon are two products that must never share a store at the same time: two job runners,
//! two transfer monitors and two engine supervisors on one database produce doubled work, not a corrupt one. Each
//! installation therefore locks the folder while it runs, and the other refuses it with a message that says which
//! app has it.
//!
//! The lock is a file lock, so it goes away with the process — a quit, a crash or a `kill -9` all free the folder.
//! That is the point: the marker alone used to refuse a folder forever, even with nobody running, and a store could
//! never change hands. The marker is still written, because it names the last owner in the message and for a human
//! reading the folder; the lock is what decides.

use std::fmt;
use std::fs::{self, File, OpenOptions, TryLockError};
use std::io;
use std::path::Path;
use std::str::FromStr;

use thiserror::Error;

/// The file that records which app ran last, for the refusal message and for a person reading the folder.
const FILE: &str = "posture";
/// The file the running app locks. Separate from the marker, so rewriting the marker never drops the lock.
const LOCK: &str = "posture.lock";

/// The two long-lived installations. The CLI is not one: it opens the store for one transaction and exits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Posture {
    Desktop,
    Daemon,
}

impl Posture {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Desktop => "desktop",
            Self::Daemon => "daemon",
        }
    }
}

impl fmt::Display for Posture {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Posture {
    type Err = ();

    fn from_str(text: &str) -> Result<Self, Self::Err> {
        match text {
            "desktop" => Ok(Self::Desktop),
            "daemon" => Ok(Self::Daemon),
            _ => Err(()),
        }
    }
}

#[derive(Debug, Error)]
pub enum PostureError {
    #[error(
        "the {found} app is using this data folder right now; quit it first. \
         The {wanted} app needs it to itself while it runs."
    )]
    Taken { wanted: Posture, found: Posture },
    #[error("reading or writing the data folder: {0}")]
    Io(#[from] io::Error),
}

/// A held claim: the folder belongs to `posture` until this is dropped or the process exits.
#[derive(Debug)]
pub struct Owner {
    posture: Posture,
    /// Held open, and locked, for the life of the claim: dropping it releases the folder.
    _lock: File,
}

impl Owner {
    #[must_use]
    pub const fn posture(&self) -> Posture {
        self.posture
    }
}

/// Claims `data_dir` for `wanted` and holds it until the returned [`Owner`] is dropped.
///
/// A folder another app is *running* on is refused. A folder whose marker names another app but that nobody is
/// using is taken over: the marker records history, the lock records the present. A folder with no marker at all is
/// claimed silently, which is also how an installation from before the marker existed is adopted.
#[expect(
    clippy::disallowed_methods,
    reason = "the posture marker is startup state, written once before the store exists"
)]
pub fn claim(data_dir: &Path, wanted: Posture) -> Result<Owner, PostureError> {
    fs::create_dir_all(data_dir)?;
    let lock = OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(data_dir.join(LOCK))?;
    match lock.try_lock() {
        Ok(()) => {}
        Err(TryLockError::WouldBlock) => {
            let found = read_marker(data_dir)?.unwrap_or(wanted);
            return Err(PostureError::Taken { wanted, found });
        }
        Err(TryLockError::Error(error)) => return Err(PostureError::Io(error)),
    }
    // The lock is ours, so no other app is using the folder; a marker left behind is only history.
    fs::write(data_dir.join(FILE), wanted.as_str())?;
    Ok(Owner {
        posture: wanted,
        _lock: lock,
    })
}

/// The posture the marker names, or `None` when there is no marker (or it names something this version does not
/// know, which is another app's business).
fn read_marker(data_dir: &Path) -> Result<Option<Posture>, PostureError> {
    let path = data_dir.join(FILE);
    match fs::read_to_string(&path) {
        Ok(found) => Ok(found.trim().parse().ok()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(PostureError::Io(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_fresh_folder_belongs_to_whoever_claims_it_first() {
        let dir = tempfile::tempdir().unwrap();
        let data_dir = dir.path().join("data");

        let owner = claim(&data_dir, Posture::Daemon).expect("a new folder is free");

        assert_eq!(owner.posture(), Posture::Daemon);
        assert_eq!(
            fs::read_to_string(data_dir.join(FILE)).unwrap(),
            "daemon",
            "the marker records the owner"
        );
    }

    #[test]
    fn a_folder_another_app_is_using_is_refused_and_named() {
        let dir = tempfile::tempdir().unwrap();
        let _desktop = claim(dir.path(), Posture::Desktop).unwrap();

        let refused = claim(dir.path(), Posture::Daemon);
        let Err(PostureError::Taken { wanted, found }) = refused else {
            panic!("expected a refusal, got {refused:?}");
        };
        assert_eq!(wanted, Posture::Daemon);
        assert_eq!(found, Posture::Desktop);
        assert!(
            PostureError::Taken { wanted, found }
                .to_string()
                .contains("desktop"),
            "the message says which app has the folder"
        );
    }

    #[test]
    fn two_instances_of_one_posture_are_still_two_writers() {
        let dir = tempfile::tempdir().unwrap();
        let _first = claim(dir.path(), Posture::Desktop).unwrap();

        assert!(matches!(
            claim(dir.path(), Posture::Desktop),
            Err(PostureError::Taken { .. })
        ));
    }

    #[test]
    fn a_quit_app_frees_the_folder_for_the_other_posture() {
        let dir = tempfile::tempdir().unwrap();
        {
            let _desktop = claim(dir.path(), Posture::Desktop).unwrap();
        }

        let owner = claim(dir.path(), Posture::Daemon).expect("the desktop app is gone");

        assert_eq!(owner.posture(), Posture::Daemon);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), "daemon");
    }

    #[test]
    #[expect(
        clippy::disallowed_methods,
        reason = "the test plants a marker left by an app that is not running"
    )]
    fn a_marker_from_a_crashed_run_is_taken_over() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), "desktop").unwrap();

        let owner = claim(dir.path(), Posture::Daemon).expect("nobody holds the folder");

        assert_eq!(owner.posture(), Posture::Daemon);
        assert_eq!(fs::read_to_string(dir.path().join(FILE)).unwrap(), "daemon");
    }

    #[test]
    fn two_folders_do_not_see_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let one = dir.path().join("one");
        let two = dir.path().join("two");

        let _desktop = claim(&one, Posture::Desktop).unwrap();
        let _daemon = claim(&two, Posture::Daemon).expect("another folder is another store");

        assert_eq!(read_marker(&two).unwrap(), Some(Posture::Daemon));
    }
}
