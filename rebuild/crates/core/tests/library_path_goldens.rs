//! Port of `library-and-transfer-state.test.ts` path and naming cases (M3-U2).

use std::collections::HashSet;
use std::path::PathBuf;

use domain::ReleaseId;
use dss_core::library::{clean_file_name, pick_album_folder, safe_path_segment, unique_file_name};

#[test]
fn album_folder_is_flat_and_clashes_with_release_id() {
    let root = PathBuf::from("/tmp/library-test");
    let plain = root.join("Kraftwerk - Radioactivity");
    assert_eq!(
        pick_album_folder(
            root.as_path(),
            "Kraftwerk",
            "Radioactivity",
            ReleaseId(42),
            None,
            &HashSet::new()
        ),
        plain
    );
    let mut claimed = HashSet::new();
    claimed.insert(plain.clone());
    assert_eq!(
        pick_album_folder(
            root.as_path(),
            "Kraftwerk",
            "Radioactivity",
            ReleaseId(42),
            None,
            &claimed
        ),
        root.join("Kraftwerk - Radioactivity [42]")
    );
    assert_eq!(
        pick_album_folder(
            root.as_path(),
            "Kraftwerk",
            "Radioactivity",
            ReleaseId(42),
            Some(plain.as_path()),
            &claimed
        ),
        plain
    );
}

#[test]
fn cleans_junk_peer_file_names() {
    assert_eq!(
        clean_file_name("Brian Harden - Wet Dreams (2024 Remaster) www.electronicfresh.com.aif"),
        "Brian Harden - Wet Dreams (2024 Remaster).aif"
    );
    assert_eq!(
        clean_file_name("13-swoop-black_market_(gregor_tresher_mix)-www.newpct.com.mp3"),
        "13-swoop-black market (gregor tresher mix).mp3"
    );
    assert_eq!(clean_file_name("01  Try It Out.flac"), "01 Try It Out.flac");
    assert_eq!(
        clean_file_name("09. I Believe In You (1).flac"),
        "09. I Believe In You.flac"
    );
    assert_eq!(clean_file_name("01 One.flac"), "01 One.flac");
}

#[test]
fn unique_file_name_adds_a_counter_before_the_extension() {
    let folder = PathBuf::from("/tmp/unique");
    let taken = folder.join("01 Track.flac");
    let exists = |path: &std::path::Path| path == taken.as_path();
    assert_eq!(
        unique_file_name(folder.as_path(), "01 Track.flac", |_| false),
        taken
    );
    assert_eq!(
        unique_file_name(folder.as_path(), "01 Track.flac", exists),
        folder.join("01 Track (2).flac")
    );
}

#[test]
fn safe_path_segment_golden() {
    assert_eq!(
        safe_path_segment("AC/DC: Back in Black?"),
        "AC DC Back in Black"
    );
}
