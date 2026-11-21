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
    CopyCandidate, CopyReason, Duplicates, FiledTrack, FolderScan, Plan, Renaming, album_folder,
    apply_all, duplicates, filed_tracks, plan_for, rename_all, repointed, same_track_name,
    scan_folder,
};
use dss_core::library::{FileTagWriter, LibraryFs, StdLibraryFs};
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
        position: "A1".into(),
        year: Some(2005),
        genres: vec!["Electronic".into()],
        styles: vec!["Synth-pop".into()],
        label: Some("Warp Records".into()),
        catalog_number: Some("WARP123".into()),
        tagged_size: None,
        tagged_at: None,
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
            credited_variant: false,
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
    let dir = std::env::temp_dir().join(format!("dss-tools-rename-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let from = dir.join("from.flac");
    std::fs::write(&from, b"audio").unwrap();
    let to = dir.join("to.flac");

    StdLibraryFs.rename(&from, &to).unwrap();

    assert!(!from.exists(), "the old name is gone");
    assert!(to.exists(), "the new name is there");
    std::fs::remove_dir_all(&dir).ok();
}

/// The 24-Carat Black folder: one album under two naming conventions, the second repeating the performer with a
/// "The" the release artist does not carry. The release says "24 Carat Black", the vinyl rip's files say "The
/// 24-Carat Black", so `library_stem` cannot strip the credit and the two spellings get different keys — which is
/// exactly what the credited-name pass is for.
fn two_rips(root: &Path) -> Vec<FiledTrack> {
    let durations = [
        (
            "01. Synopsis One In The Ghetto God Save The World.flac",
            519.0_f64,
        ),
        (
            "1. The 24-Carat Black - Synopsis One In The Ghetto God Save The World.flac",
            516.8,
        ),
        ("02. Poverty's Paradise.flac", 762.9),
        ("03. Brown-Baggin'.flac", 406.7),
        ("08. 24-Carat Black (Theme).flac", 435.0),
    ];
    std::fs::create_dir_all(root).unwrap();
    durations
        .iter()
        .enumerate()
        .map(|(index, (name, wanted))| {
            let path = root.join(name);
            // A real FLAC at the length the pair needs: the check reads the header, not a field.
            let status = std::process::Command::new("ffmpeg")
                .args(["-v", "quiet", "-y", "-f", "lavfi", "-i"])
                .arg(format!("sine=frequency=440:duration={wanted}"))
                .arg("-c:a")
                .arg("flac")
                .arg(&path)
                .status()
                .expect("ffmpeg writes the fixture");
            assert!(status.success(), "generated {name}");
            FiledTrack {
                release: ReleaseId(7),
                file: FileId(i64::try_from(index).unwrap()),
                path,
                artist: "24 Carat Black".into(),
                album: "Ghetto: Misfortune's Wealth".into(),
                title: name.to_string(),
                position: String::new(),
                year: Some(1973),
                genres: Vec::new(),
                styles: Vec::new(),
                label: None,
                catalog_number: None,
                tagged_size: None,
                tagged_at: None,
            }
        })
        .collect()
}

#[test]
fn two_naming_conventions_for_one_album_are_a_credited_duplicate() {
    let dir = std::env::temp_dir().join(format!("dss-tools-rips-{}", std::process::id()));
    let tracks = two_rips(&dir);

    let found = duplicates(&tracks);

    assert_eq!(
        found,
        [Duplicates {
            title: "01. Synopsis One In The Ghetto God Save The World.flac".into(),
            release: ReleaseId(7),
            // The plainer name comes first: it is the one worth keeping.
            files: vec![FileId(0), FileId(1)],
            credited_variant: true,
        }]
    );

    std::fs::remove_dir_all(&dir).ok();
}
#[test]
fn a_credited_name_whose_length_disagrees_is_a_different_recording() {
    let dir = std::env::temp_dir().join(format!("dss-tools-takes-{}", std::process::id()));
    let mut tracks = two_rips(&dir);
    // The vinyl rip of the same title at three minutes instead of the digital five: two recordings, not a copy.
    let shorter =
        dir.join("1. The 24-Carat Black - Synopsis One In The Ghetto God Save The World.flac");
    let status = std::process::Command::new("ffmpeg")
        .args(["-v", "quiet", "-y", "-f", "lavfi", "-i"])
        .arg("sine=frequency=440:duration=180")
        .args(["-c:a", "flac", "-f", "flac", "-y"])
        .arg(&shorter)
        .status()
        .expect("ffmpeg rewrites the fixture");
    assert!(status.success());
    tracks[1].path = shorter;

    assert_eq!(duplicates(&tracks), [], "different lengths are two takes");
    std::fs::remove_dir_all(&dir).ok();
}

/// Writes a real audio file of `secs` seconds under `root`, so the scan reads a header rather than a field.
fn audio(root: &Path, name: &str, secs: u32) -> PathBuf {
    std::fs::create_dir_all(root).unwrap();
    let path = root.join(name);
    let codec = match name.rsplit('.').next().unwrap_or_default() {
        "mp3" => "libmp3lame",
        "aif" | "aiff" => "pcm_s16be",
        _ => "flac",
    };
    let status = std::process::Command::new("ffmpeg")
        .args(["-v", "quiet", "-y", "-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:duration={secs}"))
        .args(["-c:a", codec])
        .arg(&path)
        .status()
        .expect("ffmpeg writes the fixture");
    assert!(status.success(), "generated {name}");
    path
}

/// `Release 1426`: six FLAC tracks the database knows, beside a lossy rip of the same takes it has no row for.
#[test]
fn a_lossy_copy_beside_its_lossless_track_is_a_candidate() {
    let dir = std::env::temp_dir().join(format!("dss-scan-lossy-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - Give Some More.flac", 5);
    audio(&dir, "01 Give Some More.mp3", 5);

    let kept = track(
        1426,
        1,
        dir.join("01 - Give Some More.flac").to_str().unwrap(),
        "Give Some More",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(scan.candidates.len(), 1);
    assert_eq!(scan.candidates[0].why, CopyReason::LossyCopy);
    assert!(scan.candidates[0].path.ends_with("01 Give Some More.mp3"));
    assert_eq!(scan.candidates[0].kept, kept.path);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn an_aif_beside_its_flac_is_a_candidate() {
    let dir = std::env::temp_dir().join(format!("dss-scan-aif-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - Give Some More.flac", 5);
    audio(&dir, "01 Give Some More.aif", 5);

    let kept = track(
        1426,
        1,
        dir.join("01 - Give Some More.flac").to_str().unwrap(),
        "Give Some More",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates.len(),
        1,
        "an AIF beside its FLAC is redundant"
    );
    assert_eq!(scan.candidates[0].why, CopyReason::WorseLossless);
    assert!(scan.candidates[0].path.ends_with("01 Give Some More.aif"));
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_flac_never_deletes_another_flac_of_the_same_length() {
    let dir = std::env::temp_dir().join(format!("dss-scan-flac2-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - One.flac", 5);
    audio(&dir, "01 One (2).flac", 5);

    let kept = track(1, 1, dir.join("01 - One.flac").to_str().unwrap(), "One");
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates,
        [],
        "an equally-ranked lossless copy is left alone: the folder may hold a genuine second copy"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_wav_is_redundant_beside_its_flac() {
    let dir = std::env::temp_dir().join(format!("dss-scan-wav-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - One.flac", 5);
    audio(&dir, "01 One.wav", 5);

    let kept = track(1, 1, dir.join("01 - One.flac").to_str().unwrap(), "One");
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(scan.candidates.len(), 1);
    assert_eq!(scan.candidates[0].why, CopyReason::WorseLossless);
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn two_lossy_files_of_one_track_delete_neither() {
    let dir = std::env::temp_dir().join(format!("dss-scan-lossy2-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - Paper Girl.flac", 5);
    audio(&dir, "01 Paper Girl.mp3", 5);
    audio(&dir, "01 Paper Girl (2).mp3", 5);

    let kept = track(
        1,
        1,
        dir.join("01 - Paper Girl.flac").to_str().unwrap(),
        "Paper Girl",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates.len(),
        2,
        "both MP3s are lossy copies of the FLAC"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_folder_with_many_untracked_files_is_reported_and_still_yields_candidates() {
    let dir = std::env::temp_dir().join(format!("dss-scan-extra-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    // Six indexed tracks, as release 1426 has …
    let mut known = Vec::new();
    for index in 1..=6 {
        let path = audio(&dir, &format!("{index:02} - Track {index}.flac"), 3);
        known.push(track(
            1426,
            index,
            path.to_str().unwrap(),
            &format!("Track {index}"),
        ));
    }
    // … and thirteen files the index does not know, which crosses the report threshold.
    for index in 1..=6 {
        audio(&dir, &format!("{index:02} Track {index}.mp3"), 3);
    }
    for index in 1..=7 {
        audio(&dir, &format!("{index:02} Other {index}.mp3"), 11);
    }
    let refs: Vec<&FiledTrack> = known.iter().collect();

    let scan = scan_folder(&StdLibraryFs, &dir, &refs);

    let extra = scan
        .extra_copies
        .expect("thirteen untracked files cross the threshold");
    assert_eq!(extra.indexed, 6);
    assert_eq!(extra.untracked, 13);
    assert_eq!(
        scan.candidates.len(),
        6,
        "the report does not suppress the lossy copies it can still recognise"
    );
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_file_whose_header_cannot_be_read_is_never_a_candidate() {
    let dir = std::env::temp_dir().join(format!("dss-scan-broken-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - Paper Girl.flac", 5);
    // A truncated download: the name pairs, the bytes are not audio.
    std::fs::write(dir.join("01 Paper Girl.mp3"), b"not audio").unwrap();

    let kept = track(
        1,
        1,
        dir.join("01 - Paper Girl.flac").to_str().unwrap(),
        "Paper Girl",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates,
        [],
        "R12: a duration that cannot be read is not evidence of a duplicate"
    );
    assert_eq!(scan.untracked.len(), 1, "it is still listed as untracked");
    std::fs::remove_dir_all(&dir).ok();
}

#[test]
fn a_same_length_file_with_a_different_name_is_not_a_candidate() {
    // This started as a test of "duration is the whole signal". It is not: a length coincidence destroyed audio on
    // the live library, so the names must agree first and the length only confirms.
    let dir = std::env::temp_dir().join(format!("dss-scan-ambiguous-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    audio(&dir, "01 - Paper Girl.flac", 3);
    audio(&dir, "07 Something Else.mp3", 3);

    let kept = track(
        1,
        1,
        dir.join("01 - Paper Girl.flac").to_str().unwrap(),
        "Paper Girl",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates,
        [],
        "a different name is a different track, whatever its length"
    );
    std::fs::remove_dir_all(&dir).ok();
}

/// `apply_all` writes tags, deletes only what the report listed, then moves.
fn apply_fixture() -> (PathBuf, FiledTrack, FolderScan) {
    let dir = std::env::temp_dir().join(format!("dss-apply-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    let lossless = audio(&dir, "01 - Paper Girl.flac", 5);
    audio(&dir, "01 Paper Girl.mp3", 5);
    let kept = track(1, 1, lossless.to_str().unwrap(), "Paper Girl");
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);
    (dir, kept, scan)
}

#[test]
fn apply_refuses_to_delete_a_file_the_report_does_not_list() {
    let (dir, kept, scan) = apply_fixture();
    assert_eq!(scan.candidates.len(), 1, "the fixture has a candidate");
    let plans = [(&kept, Plan::Leave)];

    let applied = apply_all(
        &StdLibraryFs,
        &FileTagWriter,
        &plans,
        &scan.candidates,
        &std::collections::HashSet::new(),
        Renaming::Never,
    );

    assert_eq!(applied.deleted, 0, "nothing was deleted");
    assert!(
        applied
            .failed
            .iter()
            .any(|f| f.contains("the report does not list it")),
        "{:?}",
        applied.failed
    );
    assert!(scan.candidates[0].path.exists(), "the file is still there");
    drop(std::fs::remove_dir_all(&dir));
}

#[test]
fn apply_deletes_exactly_the_listed_candidate() {
    let (dir, kept, scan) = apply_fixture();
    let listed: std::collections::HashSet<PathBuf> =
        scan.candidates.iter().map(|c| c.path.clone()).collect();
    let plans = [(&kept, Plan::Leave)];

    let applied = apply_all(
        &StdLibraryFs,
        &FileTagWriter,
        &plans,
        &scan.candidates,
        &listed,
        Renaming::Never,
    );

    assert_eq!(applied.deleted, 1);
    assert!(!scan.candidates[0].path.exists(), "the duplicate is gone");
    assert!(kept.path.exists(), "the track it kept is untouched");
    drop(std::fs::remove_dir_all(&dir));
}

#[test]
fn apply_writes_the_tags_before_it_anything_else() {
    let (dir, kept, scan) = apply_fixture();
    let mut rich = kept.clone();
    rich.styles = vec!["Fusion".into(), "Jazz-Funk".into()];
    rich.label = Some("The Rocket Record Company".into());
    let plans = [(&rich, Plan::Leave)];

    let applied = apply_all(
        &StdLibraryFs,
        &FileTagWriter,
        &plans,
        &scan.candidates,
        &std::collections::HashSet::new(),
        Renaming::Never,
    );

    assert_eq!(
        applied.tagged, 1,
        "the track was retagged: {:?}",
        applied.failed
    );
    // Read the file back and confirm the fields landed, not just that the call returned.
    let current = dss_core::library::report::tag_snapshot(&rich.path).expect("a readable tag");
    assert_eq!(current.label.as_deref(), Some("The Rocket Record Company"));
    assert_eq!(current.album.as_deref(), Some("Tender Buttons"));
    assert!(
        dss_core::library::read_audio(&rich.path).is_some(),
        "still audio"
    );
    drop(std::fs::remove_dir_all(&dir));
}

#[test]
fn a_deleted_duplicate_row_points_at_the_file_that_survived() {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["A1"])
        .track_title("A1", "Paper Girl")
        .filed("A1", FileId(1))
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();

    let kept = PathBuf::from("/lib/01 - Paper Girl.flac");
    let gone = PathBuf::from("/lib/01 Paper Girl.mp3");
    // Point the row at the copy that is about to be deleted, which is the case that needs settling.
    conn.execute(
        "UPDATE tracks SET filed_path = ?1 WHERE filed_path IS NOT NULL",
        [gone.to_string_lossy().into_owned()],
    )
    .unwrap();

    let deleted = [CopyCandidate {
        path: gone.clone(),
        kept: kept.clone(),
        why: CopyReason::LossyCopy,
    }];
    let changed = dss_core::library::tools::settle_rows(&conn, &[], &deleted, &[], 0).unwrap();

    assert_eq!(changed, 1);
    let tracks = filed_tracks(&conn).unwrap();
    assert_eq!(tracks[0].path, kept, "the row follows the surviving file");
}

/// The name gate. Duration alone said yes to all of these; every one is a different track, and deleting on that
/// signal destroys audio. These are real pairs the dry run produced on the live library.
#[test]
fn two_different_tracks_of_the_same_length_are_never_a_pair() {
    let same_length = [
        ("10 Big T.mp3", "06 - Jade 4U - Rock It To The Bone.flac"),
        ("06 Big Brother.mp3", "10 I Am a Woman.flac"),
        ("10 I Am A Woman.mp3", "06 Big Brother.flac"),
        (
            "10. Whitey On The Moon.mp3",
            "04 No Knock (without Intro).aiff",
        ),
        ("06-Uptown Downtown.mp3", "04 - A Lotta Colada.flac"),
        (
            "Why Don't You.aiff",
            "Cleo Sol - Rose in the Dark - 05 - Rose in the Dark.flac",
        ),
    ];
    for (gone, kept) in same_length {
        assert!(
            !same_track_name(Path::new(gone), Path::new(kept)),
            "{gone} is not {kept}"
        );
    }
}

#[test]
fn the_same_track_under_two_decorations_is_one_track() {
    let pairs = [
        // Numbering that differs by a separator or a prefix.
        ("01 - Give Some More.flac", "01 Give Some More.aif"),
        ("01 Give Some More.aif", "1 01 - Give Some More.flac"),
        // A performer credit the other name leaves out.
        ("1-06 Easing.flac", "06 - george & glen miller - easing.mp3"),
        // A peer's site tag in the name.
        (
            "01-jimmy bennett x the family--hold that groove-5586de32.flac",
            "01 - Hold That Groove.mp3",
        ),
    ];
    for (a, b) in pairs {
        assert!(
            same_track_name(Path::new(a), Path::new(b)),
            "{a} should pair with {b}"
        );
    }
}

#[test]
fn a_duration_match_alone_no_longer_pairs_two_different_tracks() {
    let dir = std::env::temp_dir().join(format!("dss-scan-names-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    // Same length, different songs: the fixture that used to produce a deletion.
    audio(&dir, "10 - I Am a Woman.flac", 5);
    audio(&dir, "06 Big Brother.mp3", 5);

    let kept = track(
        1,
        1,
        dir.join("10 - I Am a Woman.flac").to_str().unwrap(),
        "I Am a Woman",
    );
    let scan = scan_folder(&StdLibraryFs, &dir, &[&kept]);

    assert_eq!(
        scan.candidates,
        [],
        "the names disagree, so the length is a coincidence and nothing is deleted"
    );
    std::fs::remove_dir_all(&dir).ok();
}

/// The titles the import wrote from file names. Every one of these is a real row on this library.
#[test]
fn a_title_that_is_really_a_filename_is_recognised() {
    let cases = [
        ("black - 01 make it hard", "2000 Black", "Make It Hard"),
        (
            "CD01 01. Landslide - Hear My People",
            "Various",
            "Out Patients 2",
        ),
        (
            "Nubian Mindz - Urban Beats (Original)",
            "Nubian Mindz",
            "Urban Beats",
        ),
        (
            "IG Culture - Likwid Biskit Presents Anthology- then & now - 03 03 Complete Worries",
            "Likwid Biskit",
            "Complete Worries / Senõr Yesterday (Sick To My Stomach)",
        ),
        ("Seiji - Silver Blossom", "Seiji", "Into The Now"),
    ];
    for (title, artist, album) in cases {
        assert!(
            dss_core::library::track_title::title_looks_like_a_filename(title, artist, album),
            "{title:?} should be recognised as a filename"
        );
    }
}

/// Titles that legitimately contain a hyphen or a number. Overwriting one of these would be worse than leaving a bad
/// title in place, so the rule has to leave them alone.
#[test]
fn a_real_title_is_not_mistaken_for_a_filename() {
    let cases = [
        ("Make It Hard", "2000 Black", "Make It Hard"),
        ("Stay - Go", "Someone", "Album"),
        ("Part 1 - Part 2", "Someone", "Album"),
        ("Urban Beats (Original)", "Nubian Mindz", "Urban Beats"),
        ("Give Some More", "Solution", "Fully Interlocking"),
        ("1999", "Someone", "Album"),
        ("Song For My Lady", "McCoy Tyner", "Song For My Lady"),
        ("Do What Makes You Feel Good", "Someone", "Album"),
    ];
    for (title, artist, album) in cases {
        assert!(
            !dss_core::library::track_title::title_looks_like_a_filename(title, artist, album),
            "{title:?} is a real title and must be left alone"
        );
    }
}

#[test]
fn a_polluted_title_is_repaired_by_stripping_the_filename_prefix() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Nubian Mindz', 'Urban Beats', '[]', '[]', 'collection', 1, 'not_hunted', 2, 2, 0, 2, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    for (position, title) in [
        ("A1", "Urban Beats (Original)"),
        ("A2", "Nubian Mindz - Urban Beats (Remix)"),
    ] {
        conn.execute(
            "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
             VALUES (1, ?1, 0, ?2, 1, 'missing')",
            rusqlite::params![position, title],
        )
        .unwrap();
    }

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 1, "the polluted one was rewritten");
    let a2: String = conn
        .query_row(
            "SELECT title FROM tracks WHERE release_id = 1 AND position = 'A2'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(a2, "Urban Beats (Remix)", "the prefix is gone");
    let a1: String = conn
        .query_row(
            "SELECT title FROM tracks WHERE release_id = 1 AND position = 'A1'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(a1, "Urban Beats (Original)", "the clean title is untouched");
}

#[test]
fn a_repeated_position_is_collapsed_rather_than_left() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Someone', 'An Album', '[]', '[]', 'collection', 1, 'not_hunted', 1, 1, 0, 1, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    // A numbered folder and a numbered file produced the number twice; the words after it are the real title.
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
         VALUES (1, 'A1', 0, '03 03 Complete Worries', 1, 'missing')",
        [],
    )
    .unwrap();

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 1);
    let title: String = conn
        .query_row("SELECT title FROM tracks WHERE release_id = 1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "Complete Worries", "the doubled number is gone");
}

#[test]
fn a_title_no_rule_can_repair_is_counted_not_invented() {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt, track_count,
             wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Someone', 'An Album', '[]', '[]', 'collection', 1, 'not_hunted', 1, 1, 0, 1, 0, 0, 'hunting')",
        [],
    )
    .unwrap();
    // Looks like a filename by its extension, but nothing in it can be stripped safely.
    conn.execute(
        "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome)
         VALUES (1, 'A1', 0, 'Track 05.mp3', 1, 'missing')",
        [],
    )
    .unwrap();

    let repair = dss_core::library::track_title::repair_polluted_titles(&conn).unwrap();

    assert_eq!(repair.repaired, 0, "nothing was guessed at");
    assert_eq!(repair.needs_fetch, 1, "the release is reported instead");
    let title: String = conn
        .query_row("SELECT title FROM tracks WHERE release_id = 1", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(title, "Track 05.mp3", "the bad title is left as it was");
}

/// The whole point of `Renaming::Never`: a tagging pass must not move a file, because every other app holding the
/// old path stops resolving it.
#[test]
fn a_pass_that_does_not_rename_leaves_every_path_exactly_as_it_was() {
    let dir = std::env::temp_dir().join(format!("dss-norename-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    std::fs::create_dir_all(&dir).unwrap();
    // A name the filing rules would rewrite, so the planner wants to move it.
    let messy = audio(&dir, "01 - Broadcast - Paper Girl (2005).flac", 3);
    let before = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name())
        .collect::<Vec<_>>();

    let track = track(1, 1, messy.to_str().unwrap(), "Paper Girl");
    let plan = plan_for(&track, &dir);
    assert!(
        matches!(plan, Plan::Move { .. }),
        "the fixture is one the planner wants to rename"
    );
    let plans = [(&track, plan)];

    let applied = apply_all(
        &StdLibraryFs,
        &FileTagWriter,
        &plans,
        &[],
        &std::collections::HashSet::new(),
        Renaming::Never,
    );

    assert_eq!(applied.moved, 0, "nothing moved");
    assert!(applied.renamed.is_empty(), "and nothing was logged");
    assert!(messy.exists(), "the file is still at its old path");
    let after = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(Result::ok)
        .map(|e| e.file_name())
        .collect::<Vec<_>>();
    assert_eq!(before, after, "the folder listing is unchanged");
    drop(std::fs::remove_dir_all(&dir));
}

#[test]
fn a_pass_that_does_rename_records_where_the_file_went() {
    let dir = std::env::temp_dir().join(format!("dss-yesrename-{}", std::process::id()));
    drop(std::fs::remove_dir_all(&dir));
    std::fs::create_dir_all(&dir).unwrap();
    let messy = audio(&dir, "01 - Broadcast - Paper Girl (2005).flac", 3);

    let track = track(1, 1, messy.to_str().unwrap(), "Paper Girl");
    let plans = [(&track, plan_for(&track, &dir))];

    let applied = apply_all(
        &StdLibraryFs,
        &FileTagWriter,
        &plans,
        &[],
        &std::collections::HashSet::new(),
        Renaming::Yes,
    );

    assert_eq!(applied.moved, 1);
    assert_eq!(applied.renamed.len(), 1, "the move is recorded for the log");
    assert!(!messy.exists(), "the old path is gone");
    drop(std::fs::remove_dir_all(&dir));
}
