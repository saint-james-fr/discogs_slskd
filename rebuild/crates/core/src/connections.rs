//! Connections (story 14.4): one read that answers "is everything the app talks to actually there?" — the engine,
//! the port peers dial, and whether the three folders the app files into still line up.
//!
//! Each answer is a check with a status and a sentence, the same shape the doctor uses, so the settings page can
//! render a table instead of inventing a layout per connection. Pure: the caller passes what it knows (the engine
//! state and the port probe), because core does no network I/O.

use std::path::Path;

use crate::engine::{EngineState, Severity};
use crate::settings::Folders;
use crate::volumes::folders_listable;

/// How one connection stands.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    Ok,
    /// Nothing is wrong yet: still starting, still signing in.
    Pending,
    /// Broken, and the user has to do something.
    Fail,
    /// Off by choice or not configured: not a problem, and not checked.
    Idle,
}

impl Link {
    /// A severity read from the engine's own line, so the rail and this table can never disagree.
    #[must_use]
    pub const fn of_severity(severity: Severity) -> Self {
        match severity {
            Severity::Ok => Self::Ok,
            Severity::Pending => Self::Pending,
            Severity::Fail => Self::Fail,
        }
    }
}

/// One line of the connections table.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Connection {
    pub name: &'static str,
    pub link: Link,
    pub detail: String,
}

/// The folder alignment check (14.4): the three roots must be readable, and the library must not sit inside the
/// downloads or incomplete tree, since filing would then be moving a file into the folder it is leaving.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FolderAlignment {
    pub readable: bool,
    /// Set when one root is nested in another, which the app cannot file into.
    pub nested: Option<String>,
}

#[must_use]
pub fn align_folders(folders: &Folders) -> FolderAlignment {
    let nested = [
        (
            "library",
            folders.library.as_path(),
            "downloads",
            folders.downloads.as_path(),
        ),
        (
            "library",
            folders.library.as_path(),
            "incomplete",
            folders.incomplete.as_path(),
        ),
        (
            "incomplete",
            folders.incomplete.as_path(),
            "downloads",
            folders.downloads.as_path(),
        ),
    ]
    .into_iter()
    .find_map(|(inner_name, inner, outer_name, outer)| {
        nested_in(inner, outer).then(|| format!("{inner_name} is inside {outer_name}"))
    });
    FolderAlignment {
        readable: folders_listable(folders),
        nested,
    }
}

/// Whether `path` is `root` or below it. Both are compared after the caller's own resolution, so this only has to
/// answer the shape question; a symlinked root that points elsewhere is the reachability check's business.
fn nested_in(path: &Path, root: &Path) -> bool {
    !root.as_os_str().is_empty() && path != root && path.starts_with(root)
}

/// The whole table: the engine, the inbound port, and the folders.
#[must_use]
pub fn connections(
    engine: &EngineState,
    folders: Option<&Folders>,
    port: Option<(u16, bool, String)>,
) -> Vec<Connection> {
    let mut rows = Vec::with_capacity(4);

    let line = engine.line();
    rows.push(Connection {
        name: "Soulseek engine",
        link: Link::of_severity(line.severity),
        detail: line.detail,
    });

    rows.push(match port {
        Some((port, reachable, detail)) => Connection {
            name: "Inbound port",
            link: if reachable { Link::Ok } else { Link::Fail },
            detail: format!("{detail} (port {port})"),
        },
        None => Connection {
            name: "Inbound port",
            link: Link::Idle,
            detail: "Not checked yet. Peers cannot reach you until this port is open.".to_owned(),
        },
    });

    match folders {
        Some(folders) => {
            let alignment = align_folders(folders);
            let detail = match (&alignment.nested, alignment.readable) {
                (Some(nested), _) => {
                    format!("{nested}: filing cannot move a file into its own folder.")
                }
                (None, true) => format!(
                    "Downloads {}, incomplete {}, library {}.",
                    folders.downloads.display(),
                    folders.incomplete.display(),
                    folders.library.display()
                ),
                (None, false) => "A folder could not be read: is the disk mounted?".to_owned(),
            };
            rows.push(Connection {
                name: "Folders",
                link: if alignment.readable && alignment.nested.is_none() {
                    Link::Ok
                } else {
                    Link::Fail
                },
                detail,
            });
        }
        None => rows.push(Connection {
            name: "Folders",
            link: Link::Idle,
            detail: "Choose the download folders to start Soulseek.".to_owned(),
        }),
    }
    rows
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;
    use crate::engine::Missing;

    fn folders(downloads: &str, incomplete: &str, library: &str) -> Folders {
        Folders {
            downloads: PathBuf::from(downloads),
            incomplete: PathBuf::from(incomplete),
            library: PathBuf::from(library),
        }
    }

    #[test]
    fn a_library_inside_the_downloads_folder_is_named() {
        let alignment = align_folders(&folders("/music/dl", "/music/inc", "/music/dl/library"));
        assert_eq!(
            alignment.nested,
            Some("library is inside downloads".to_owned())
        );
    }

    #[test]
    fn sibling_roots_are_aligned() {
        let alignment = align_folders(&folders("/music/dl", "/music/inc", "/music/lib"));
        assert_eq!(alignment.nested, None);
    }

    #[test]
    fn the_engine_line_is_the_rails_line() {
        let engine = EngineState::NotSetUp(Missing::Account);
        let rows = connections(&engine, None, None);
        assert_eq!(rows[0].link, Link::Fail);
        assert_eq!(rows[0].detail, engine.line().detail);
        assert_eq!(
            rows[1].link,
            Link::Idle,
            "an unchecked port is not a failure"
        );
        assert_eq!(rows[2].link, Link::Idle, "no folders, nothing to check");
    }

    #[test]
    fn an_unreachable_port_fails_and_names_it() {
        let rows = connections(
            &EngineState::Ready,
            None,
            Some((50300, false, "Connection refused".to_owned())),
        );
        assert_eq!(rows[1].link, Link::Fail);
        assert!(rows[1].detail.contains("50300"), "{}", rows[1].detail);
    }
}
