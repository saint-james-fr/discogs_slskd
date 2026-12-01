//! Which kind of installation owns a data directory.
//!
//! The desktop app and the daemon are two products that must never share a store: two job runners, two transfer
//! monitors and two engine supervisors on one database produce doubled work, not a corrupt one. Rather than build a
//! lock, each installation stamps the folder on first run and the other refuses it with a message that says which
//! app already lives there.

use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::str::FromStr;

use thiserror::Error;

/// The file that records who owns the data directory.
const FILE: &str = "posture";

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
        "this data folder belongs to the {found} app; the {wanted} app needs a folder of its own. \
         Point it somewhere else (for example with --data-dir) rather than sharing this one."
    )]
    Taken { wanted: Posture, found: Posture },
    #[error(
        "the file {path} names an app type this version does not know ({found:?}). \
         Delete it only if you know no other installation uses this folder."
    )]
    Unrecognized { path: PathBuf, found: String },
    #[error("reading or writing the data folder: {0}")]
    Io(#[from] io::Error),
}

/// Claims `data_dir` for `wanted`, or refuses it when another posture already owns it.
///
/// A folder with no marker is claimed silently: that is an installation from before the marker existed, and the
/// app that is starting is the only one it can belong to.
#[expect(
    clippy::disallowed_methods,
    reason = "the posture marker is startup state, written once before the store exists"
)]
pub fn claim(data_dir: &Path, wanted: Posture) -> Result<(), PostureError> {
    fs::create_dir_all(data_dir)?;
    let path = data_dir.join(FILE);
    match fs::read_to_string(&path) {
        Ok(found) => {
            let found = found.trim();
            match Posture::from_str(found) {
                Ok(found) if found == wanted => Ok(()),
                Ok(found) => Err(PostureError::Taken { wanted, found }),
                Err(()) => Err(PostureError::Unrecognized {
                    path,
                    found: found.to_owned(),
                }),
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            fs::write(&path, wanted.as_str())?;
            Ok(())
        }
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

        claim(&data_dir, Posture::Daemon).expect("a new folder is free");

        assert_eq!(
            fs::read_to_string(data_dir.join(FILE)).unwrap(),
            "daemon",
            "the marker records the owner"
        );
    }

    #[test]
    fn claiming_the_same_posture_twice_is_fine() {
        let dir = tempfile::tempdir().unwrap();
        claim(dir.path(), Posture::Desktop).unwrap();
        claim(dir.path(), Posture::Desktop).expect("a restart is not a conflict");
    }

    #[test]
    fn the_other_posture_is_refused_and_named() {
        let dir = tempfile::tempdir().unwrap();
        claim(dir.path(), Posture::Desktop).unwrap();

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
            "the message says which app owns the folder"
        );
    }

    #[test]
    #[expect(
        clippy::disallowed_methods,
        reason = "the test plants a marker no real app would write"
    )]
    fn an_unreadable_marker_is_an_error_not_a_guess() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join(FILE), "something else").unwrap();

        assert!(matches!(
            claim(dir.path(), Posture::Desktop),
            Err(PostureError::Unrecognized { .. })
        ));
    }
}
