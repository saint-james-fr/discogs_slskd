//! Library tools (`library-cleanup`, `repoint-library-root`, `retag_and_rename_library`): finding duplicate copies,
//! renaming files to what Discogs says, and repointing the library root.
#![cfg(test)]
#![expect(
    clippy::disallowed_methods,
    reason = "the fixture is a real file the rename exercises; a test may write it"
)]

use std::path::{Path, PathBuf};

use domain::FileId;
use domain::ReleaseId;
use domain::{ReleaseBuilder, TrackOutcome};
use dss_core::library::tools::{
    Duplicates, FiledTrack, Plan, album_folder, duplicates, filed_tracks, plan_for, rename_all,
    repointed,
};
use dss_core::library::{LibraryFs, StdLibraryFs};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;

fn track(release: i64, file: i64, path: &str, title: &str) -> FiledTrack {
    FiledTrack {
        release: ReleaseId(release),
        file: FileId(file),
        path: PathBuf::from(path),
        artist: "Broadcast".into(),
        album: "Tender Buttons".into(),
        title: title.into(),
        year: Some(2005),
        genres: vec!["Electronic".into()],
    }
}

#[test]
fn two_files_for_one_track_are_a_duplicate() {
    let tracks = vec![
        // The same song, filed twice: a re-download that landed beside the first copy.
        track(
            1,
            1,
            "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac",
            "Paper Girl",
        ),
        track(
            1,
            2,
            "/lib/Broadcast - Tender Buttons/Paper Girl (2).flac",
            "Paper Girl",
        ),
        // A different track: not a duplicate however similar the folder.
        track(
            1,
            3,
            "/lib/Broadcast - Tender Buttons/02 Microscopic.flac",
            "Microscopic",
        ),
        // The same title on another release is another release's business.
        track(
            2,
            4,
            "/lib/Broadcast - Haha Sound/01 Paper Girl.flac",
            "Paper Girl",
        ),
    ];

    assert_eq!(
        duplicates(&tracks),
        [Duplicates {
            title: "Paper Girl".into(),
            release: ReleaseId(1),
            files: vec![FileId(1), FileId(2)],
        }]
    );
}

#[test]
fn a_track_named_as_discogs_says_is_left_alone() {
    // Filing names a track `Title.ext`, with no track number; this is what it produced.
    let already = track(
        1,
        1,
        "/lib/Broadcast - Tender Buttons/Paper Girl.flac",
        "Paper Girl",
    );
    let folder = album_folder(&already);

    assert_eq!(plan_for(&already, &folder), Plan::Leave);
}

#[test]
fn a_track_named_from_the_peer_file_is_renamed() {
    // The peer's own naming, which the filing rules would have normalised.
    let messy = track(
        1,
        1,
        "/lib/Broadcast - Tender Buttons/01 - Broadcast - Paper Girl (2005).flac",
        "Paper Girl",
    );
    let folder = album_folder(&messy);

    let Plan::Move { target } = plan_for(&messy, &folder) else {
        panic!("a file named from the peer should be renamed");
    };
    assert_eq!(
        target.parent(),
        Some(folder.as_path()),
        "it stays in its folder"
    );
    let name = target.file_name().unwrap().to_string_lossy();
    assert!(name.ends_with(".flac"), "the extension is kept: {name}");
    assert!(name.contains("Paper Girl"), "the Discogs title is used");
    assert!(
        !name.contains("2005"),
        "the peer's decorations are gone: {name}"
    );
}

#[test]
fn a_dry_run_counts_without_moving_anything() {
    let messy = track(1, 1, "/lib/Album/messy name.flac", "Paper Girl");
    let folder = album_folder(&messy);
    let plan = plan_for(&messy, &folder);
    let plans = [(&messy, plan)];

    let dry = rename_all(&StdLibraryFs, &plans, true);

    assert_eq!(dry.moved, 1, "it says what it would do");
    assert!(dry.failed.is_empty());
    // Nothing was touched: the fake path never existed, so a real rename would have failed.
    assert!(!Path::new(&messy.path).exists());
}

#[test]
fn a_real_pass_reports_a_failure_instead_of_stopping() {
    let one = track(1, 1, "/nonexistent/Album/a.flac", "Paper Girl");
    let two = track(1, 2, "/nonexistent/Album/b.flac", "Microscopic");
    let plans = [
        (&one, plan_for(&one, &album_folder(&one))),
        (&two, plan_for(&two, &album_folder(&two))),
    ];

    let done = rename_all(&StdLibraryFs, &plans, false);

    assert_eq!(done.failed.len(), 2, "both were tried");
    assert_eq!(done.moved, 0);
    assert!(
        done.failed[0].contains("nonexistent"),
        "the failure names the file: {:?}",
        done.failed
    );
}

#[test]
fn repointing_the_root_moves_every_path_under_it() {
    let from = Path::new("/Volumes/Old/library");
    let to = Path::new("/Users/me/Music");

    assert_eq!(
        repointed(
            Path::new("/Volumes/Old/library/Broadcast - Tender Buttons/01 Paper Girl.flac"),
            from,
            to
        ),
        Some(PathBuf::from(
            "/Users/me/Music/Broadcast - Tender Buttons/01 Paper Girl.flac"
        ))
    );
    assert_eq!(
        repointed(Path::new("/elsewhere/file.flac"), from, to),
        None,
        "a path outside the old root is not rewritten"
    );
}

/// The tools read what filing wrote: the query joins the track's path to its release's Discogs data.
#[test]
fn filed_tracks_come_with_their_release_metadata() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .track_title("1", "Paper Girl")
        .filed("1", FileId(7))
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();

    let tracks = filed_tracks(&conn).unwrap();

    assert_eq!(tracks.len(), 1);
    assert_eq!(tracks[0].file, FileId(7));
    assert_eq!(tracks[0].title, "Paper Girl");
    assert_eq!(tracks[0].artist, "Artist");
    assert!(
        tracks[0].path.is_absolute(),
        "the path is where the file is"
    );
    let Some(TrackOutcome::Filed { path, .. }) = Some(release.tracks[0].outcome.clone()) else {
        panic!("the fixture is filed");
    };
    assert_eq!(tracks[0].path, PathBuf::from(path));
}

#[test]
fn a_renamed_file_uses_the_library_ports_rename() {
    // The port is what moves a file, so a fake can prove the source is gone and the target exists.
    let dir = std::env::temp_dir().join(format!("dss-tools-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let from = dir.join("from.flac");
    std::fs::write(&from, b"audio").unwrap();
    let to = dir.join("to.flac");

    StdLibraryFs.rename(&from, &to).unwrap();

    assert!(!from.exists(), "the old name is gone");
    assert!(to.exists(), "the new name is there");
    std::fs::remove_dir_all(&dir).ok();
}
