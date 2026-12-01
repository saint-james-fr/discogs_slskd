//! Port of today's `targetForTrack` (`library-path.ts`): one track must not grow duplicate copies on retry.

use std::path::{Path, PathBuf};

use domain::search::library_stem;

use super::fs::base_name;
use super::path::{clean_file_name, unique_file_name};

/// Returns the library path to write or reuse. See the Node original for the stem-matching rules.
pub fn target_for_track(
    folder: &Path,
    file_name: &str,
    remote_name: &str,
    artist: Option<&str>,
    adding_second_source: bool,
    file_names_in: impl Fn(&Path) -> Vec<String>,
    exists: impl Fn(&Path) -> bool,
) -> PathBuf {
    let own = folder.join(file_name);
    if adding_second_source {
        return if exists(&own) {
            unique_file_name(folder, file_name, exists)
        } else {
            own
        };
    }

    let wanted: Vec<String> = [base_name(remote_name), file_name]
        .iter()
        .map(|name| library_stem(name, artist))
        .filter(|stem| !stem.is_empty())
        .collect();
    let format_of = |name: &str| {
        Path::new(name)
            .extension()
            .and_then(|ext| ext.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase()
    };
    let format = format_of(file_name);
    if exists(&own) {
        return own;
    }
    if !wanted.is_empty() {
        let names = file_names_in(folder);
        if let Some(spelling) = names.into_iter().find(|name| {
            !name.starts_with('.')
                && format_of(name) == format
                && wanted.contains(&library_stem(name, artist))
        }) {
            return folder.join(spelling);
        }
    }
    unique_file_name(folder, file_name, exists)
}

/// `clean_file_name(base_name(remote))` — the name finalize passes as `fileName`.
pub fn cleaned_remote_base(remote_path: &str) -> String {
    clean_file_name(base_name(remote_path))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use domain::search::library_stem;

    use super::*;

    #[test]
    fn retry_finds_the_same_track_by_stem() {
        let folder = PathBuf::from("/album");
        let exists = |path: &Path| path == folder.join("01 Free Will.flac");
        let target = target_for_track(
            folder.as_path(),
            "01 - Free Will.flac",
            "1-01 - Free Will.flac",
            Some("Gil Scott-Heron"),
            false,
            |_| vec!["01 Free Will.flac".into()],
            exists,
        );
        assert_eq!(target, folder.join("01 Free Will.flac"));
    }

    #[test]
    fn copy_marker_before_alt_take_still_pairs() {
        let gil = Some("Gil Scott-Heron");
        let plain = library_stem("13 - Free Will (Alt Take 1).flac", gil);
        let copy = library_stem("13 - Free Will (Alt Take 1) (2).flac", gil);
        assert_eq!(copy, plain);
        assert_ne!(
            plain,
            library_stem("13 - Free Will.flac", gil),
            "named take is not the base track"
        );
    }

    #[test]
    fn different_track_gets_a_numbered_name() {
        let folder = PathBuf::from("/album");
        let taken = folder.join("01 Track.flac");
        let exists = |path: &Path| path == taken.as_path();
        let target = target_for_track(
            folder.as_path(),
            "02 Other.flac",
            "02 Other.flac",
            None,
            false,
            |_| vec!["01 Track.flac".into()],
            exists,
        );
        assert_eq!(target, folder.join("02 Other.flac"));
    }
}
