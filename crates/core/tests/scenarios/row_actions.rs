//! Row actions from a release page: deleting one filed copy, removing a row, and deleting a release's files.
#![expect(
    clippy::disallowed_methods,
    reason = "the fixture files are real: deleting a path and logging it is the behavior under test"
)]

use std::fs;
use std::path::{Path, PathBuf};

use domain::{FileId, Input, Position, ReleaseId};
use dss_core::jobs::Origin;
use dss_core::library::LocalFileError;
use dss_testkit::{World, release};

/// A release whose tracks are filed at real paths under the scenario library, plus the delete-log path.
fn filed_world(
    tag: &str,
    positions: &[&str],
    filed: &[&str],
) -> (World, ReleaseId, Vec<(String, PathBuf)>, PathBuf) {
    let mut w = World::new();
    let name = format!("Broadcast - {tag}");
    let id = w.sync(&release(2001, &name, positions));
    let folder = w.library_root().join(&name);
    fs::create_dir_all(&folder).expect("the album folder");
    let mut paths = Vec::new();
    for (index, position) in positions.iter().enumerate() {
        if !filed.contains(position) {
            continue;
        }
        let path = folder.join(format!("{position}.flac"));
        fs::write(&path, b"audio bytes").expect("a real filed file");
        w.handle(
            id,
            Input::LocalFileFiled {
                position: (*position).into(),
                file: FileId(i64::try_from(index + 1).expect("small fixture")),
                album_folder: folder.to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
            },
            Origin::User,
        )
        .expect("the file is filed");
        paths.push(((*position).to_owned(), path));
    }
    let log = w.library_root().join("library-deletes.tsv");
    (w, id, paths, log)
}

fn position(name: &str) -> Position {
    Position(name.to_owned())
}

#[test]
fn deleting_a_filed_track_removes_the_file_and_logs_it() {
    let (w, id, paths, log) = filed_world("Tender Buttons", &["A1", "A2"], &["A1"]);
    let path = &paths[0].1;

    w.block_on(w.app().delete_filed_track(id, position("A1"), &log))
        .expect("the delete runs");

    assert!(!path.exists(), "the library copy is gone");
    let text = fs::read_to_string(&log).expect("the delete log");
    assert!(
        text.contains(path.to_str().expect("utf-8 fixture path")),
        "{text}"
    );
    let view = w.view(id);
    let a1 = view
        .tracks
        .iter()
        .find(|track| track.position == position("A1"))
        .expect("the row stays");
    assert!(!a1.outcome.is_filed(), "the row is missing again");
    assert!(a1.wanted, "deleting a copy does not untick the track");
    assert_eq!(view.summary.rollup.filed, 0);
}

#[test]
fn deleting_a_missing_track_is_refused_and_writes_nothing() {
    let (w, id, _paths, log) = filed_world("Haha Sound", &["A1", "A2"], &["A1"]);

    let error = w
        .block_on(w.app().delete_filed_track(id, position("A2"), &log))
        .expect_err("a missing track has no file to delete");

    assert!(matches!(error, LocalFileError::NotFiled(_)));
    assert!(!log.exists(), "a refused delete writes no log");
}

#[test]
fn a_path_outside_the_library_is_refused() {
    let (mut w, id, _paths, log) = filed_world("The Noise Made By People", &["A1"], &[]);
    let outside = w
        .library_root()
        .parent()
        .expect("a parent")
        .join("outside.flac");
    fs::write(&outside, b"not the library's").expect("a real outside file");
    w.handle(
        id,
        Input::LocalFileFiled {
            position: position("A1"),
            file: FileId(9),
            album_folder: outside
                .parent()
                .expect("parent")
                .to_string_lossy()
                .into_owned(),
            path: outside.to_string_lossy().into_owned(),
        },
        Origin::User,
    )
    .expect("the filed row is stored");

    let error = w
        .block_on(w.app().delete_filed_track(id, position("A1"), &log))
        .expect_err("a path outside the library is not the app's to delete");

    assert!(matches!(error, LocalFileError::OutsideLibrary));
    assert!(outside.exists(), "the outside file is untouched");
}

#[test]
fn a_dot_dot_path_that_escapes_the_library_is_refused() {
    let (mut w, id, _paths, log) = filed_world("The Noise Made By People", &["A1"], &[]);
    let outside = w
        .library_root()
        .parent()
        .expect("a parent")
        .join("escape.flac");
    fs::write(&outside, b"not the library's").expect("a real outside file");
    let escape = w.library_root().join("..").join("escape.flac");
    w.handle(
        id,
        Input::LocalFileFiled {
            position: position("A1"),
            file: FileId(10),
            album_folder: w.library_root().join("..").to_string_lossy().into_owned(),
            path: escape.to_string_lossy().into_owned(),
        },
        Origin::User,
    )
    .expect("the filed row is stored");

    let error = w
        .block_on(w.app().delete_filed_track(id, position("A1"), &log))
        .expect_err("a lexical escape is not inside the library");

    assert!(matches!(error, LocalFileError::OutsideLibrary));
    assert!(outside.exists(), "the escaped file is untouched");
}

#[test]
fn a_path_referenced_by_another_release_is_refused() {
    let (mut w, id, paths, log) = filed_world("Tender Buttons", &["A1"], &["A1"]);
    let path = &paths[0].1;
    let other = w.sync(&release(2002, "Broadcast - Haha Sound", &["A1"]));
    w.handle(
        other,
        Input::LocalFileFiled {
            position: position("A1"),
            file: FileId(42),
            album_folder: path
                .parent()
                .expect("parent")
                .to_string_lossy()
                .into_owned(),
            path: path.to_string_lossy().into_owned(),
        },
        Origin::User,
    )
    .expect("the second release files the same path");

    let error = w
        .block_on(w.app().delete_filed_track(id, position("A1"), &log))
        .expect_err("another release still points at the file");

    assert!(matches!(error, LocalFileError::Referenced));
    assert!(path.exists());
}

#[test]
fn a_file_that_vanished_is_cleared_without_a_log_row() {
    let (w, id, paths, log) = filed_world("Tender Buttons", &["A1"], &["A1"]);
    fs::remove_file(&paths[0].1).expect("the file is gone before the app looks");

    w.block_on(w.app().delete_filed_track(id, position("A1"), &log))
        .expect("a vanished file is cleared, not an error");

    assert!(!log.exists(), "there is nothing to log");
    let view = w.view(id);
    assert!(view.tracks.iter().all(|track| !track.outcome.is_filed()));
}

#[test]
fn a_log_failure_still_clears_the_filing() {
    let (w, id, paths, _log) = filed_world("Tender Buttons", &["A1"], &["A1"]);
    let log_dir = w.library_root().join("delete-log-is-a-folder");
    fs::create_dir(&log_dir).expect("a directory where the log should be");

    let error = w
        .block_on(w.app().delete_filed_track(id, position("A1"), &log_dir))
        .expect_err("the log cannot be written");

    assert!(matches!(error, LocalFileError::Partial { deleted: 1, .. }));
    assert!(!paths[0].1.exists());
    let view = w.view(id);
    assert!(view.tracks.iter().all(|track| !track.outcome.is_filed()));
}

#[test]
fn removing_a_filed_row_deletes_its_file_then_drops_the_row() {
    let (w, id, paths, log) = filed_world("Tender Buttons", &["A1", "A2"], &["A1"]);
    let path = &paths[0].1;

    w.block_on(w.app().remove_track(id, position("A1"), &log))
        .expect("the row is removed");

    assert!(!path.exists());
    let text = fs::read_to_string(&log).expect("the delete log");
    assert!(text.contains(path.to_str().expect("utf-8 fixture path")));
    let view = w.view(id);
    assert_eq!(view.tracks.len(), 1);
    assert_eq!(view.tracks[0].position, position("A2"));
}

#[test]
fn deleting_a_releases_files_clears_every_filing() {
    let (w, id, paths, log) = filed_world("Tender Buttons", &["A1", "A2"], &["A1", "A2"]);

    let deleted = w
        .block_on(w.app().delete_release_files(id, &log))
        .expect("the release files are deleted");

    assert_eq!(deleted, 2);
    assert!(paths.iter().all(|(_, path)| !path.exists()));
    let rows = fs::read_to_string(&log).expect("the delete log");
    assert_eq!(rows.lines().count(), 3, "header plus two paths: {rows}");
    let view = w.view(id);
    assert_eq!(view.summary.rollup.filed, 0);
    assert!(view.tracks.iter().all(|track| !track.outcome.is_filed()));
}

#[test]
fn a_filed_path_whose_file_vanished_is_still_removed() {
    let (w, id, paths, _log) = filed_world("Tender Buttons", &["A1"], &["A1"]);
    fs::remove_file(&paths[0].1).expect("the file is gone before the app looks");

    // The row goes even though there is no file left to delete (the stale-file lane owns that path).
    w.block_on(
        w.app()
            .remove_track(id, position("A1"), Path::new("/nonexistent")),
    )
    .expect("the row is removed without touching a missing file");

    assert!(w.view(id).tracks.is_empty());
}

#[test]
fn deleting_a_releases_files_clears_a_vanished_copy_without_logging_it() {
    let (w, id, paths, log) = filed_world("Tender Buttons", &["A1", "A2"], &["A1", "A2"]);
    fs::remove_file(&paths[1].1).expect("one file vanished before the action");

    let deleted = w
        .block_on(w.app().delete_release_files(id, &log))
        .expect("the remaining file is deleted; the vanished one is cleared");

    assert_eq!(deleted, 1);
    assert!(!paths[0].1.exists());
    let rows = fs::read_to_string(&log).expect("the delete log");
    assert_eq!(
        rows.lines().count(),
        2,
        "header plus one logged path: {rows}"
    );
    assert!(
        w.view(id)
            .tracks
            .iter()
            .all(|track| !track.outcome.is_filed())
    );
}
