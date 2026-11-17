//! Whether configured folder roots can be listed (port of today's `volume-reachability.ts`).

use std::io::ErrorKind;
use std::path::Path;

use crate::settings::Folders;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ListOutcome {
    Listed,
    Denied,
    Unreadable,
}

fn listable(path: &Path) -> ListOutcome {
    match std::fs::read_dir(path) {
        Ok(_) => ListOutcome::Listed,
        Err(error) if matches!(error.kind(), ErrorKind::PermissionDenied) => ListOutcome::Denied,
        Err(_) => ListOutcome::Unreadable,
    }
}

fn reachable(outcome: ListOutcome) -> bool {
    matches!(outcome, ListOutcome::Listed | ListOutcome::Denied)
}

fn resolve_library(path: &Path) -> bool {
    match listable(path) {
        ListOutcome::Listed | ListOutcome::Denied => true,
        ListOutcome::Unreadable => path
            .parent()
            .filter(|parent| *parent != path)
            .is_some_and(|parent| reachable(listable(parent))),
    }
}

/// All configured roots are reachable enough to file or enqueue transfers.
pub fn folders_listable(folders: &Folders) -> bool {
    if !reachable(listable(folders.downloads.as_path())) {
        return false;
    }
    if !folders.incomplete.as_os_str().is_empty()
        && !reachable(listable(folders.incomplete.as_path()))
    {
        return false;
    }
    resolve_library(folders.library.as_path())
}
