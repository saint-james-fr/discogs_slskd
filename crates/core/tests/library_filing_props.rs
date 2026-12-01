//! P9: one on-disk file per track, no matter how many filing attempts.

use std::collections::HashSet;
use std::path::PathBuf;
use std::sync::Arc;

use domain::search::library_stem;
use domain::{Catalog, Position, ReleaseBuilder, ReleaseId, TransferId};
use dss_core::library::{LibraryFs, NoopTagWriter, file_into_library_for_transfer};
use dss_core::settings::Folders;
use dss_testkit::FakeLibraryFs;
use proptest::prelude::*;

fn folders() -> Folders {
    Folders {
        downloads: PathBuf::from("/music/downloads"),
        incomplete: PathBuf::from("/music/incomplete"),
        library: PathBuf::from("/music/library"),
    }
}

fn equivalent_remote() -> impl Strategy<Value = String> {
    prop_oneof![
        Just("1-01 - Free Will.flac".into()),
        Just("01 - Free Will.flac".into()),
        Just("Music\\Gil\\01 Free Will.flac".into()),
    ]
}

proptest! {
    #[test]
    fn refiling_same_track_leaves_one_library_file(
        remote_a in equivalent_remote(),
        remote_b in equivalent_remote(),
    ) {
        let release = ReleaseBuilder::new(ReleaseId(1))
            .catalog(Catalog {
                artist: "Gil Scott-Heron".into(),
                title: "Free Will".into(),
                ..Catalog::default()
            })
            .tracks(&["1"])
            .track_title("1", "Free Will")
            .build()
            .unwrap();
        let library = Arc::new(FakeLibraryFs::new());
        let tagger = NoopTagWriter;
        let position = Position("1".into());
        let artist = Some("Gil Scott-Heron");

        // The fake download is in the downloads folder for each request; filing consumes it.
        let landed = |remote: &str| {
            let name = remote.rsplit(['\\', '/']).next().unwrap_or("track.flac");
            library
                .write_bytes(&folders().downloads.join(name), b"audio")
                .expect("the download landed");
        };

        landed(&remote_a);
        file_into_library_for_transfer(
            library.as_ref(),
            &tagger,
            &folders(),
            &release,
            ReleaseId(1),
            &TransferId("1:1".into()),
            &position,
            &remote_a,
            false,
            &HashSet::new(),
        )
        .unwrap();
        landed(&remote_b);
        file_into_library_for_transfer(
            library.as_ref(),
            &tagger,
            &folders(),
            &release,
            ReleaseId(1),
            &TransferId("1:2".into()),
            &position,
            &remote_b,
            false,
            &HashSet::new(),
        )
        .unwrap();

        let album = PathBuf::from("/music/library/Gil Scott-Heron - Free Will");
        let paths = library.paths_under(album.as_path());
        prop_assert_eq!(paths.len(), 1, "P9 expects one file per track");

        let file_name = paths[0].file_name().unwrap().to_string_lossy();
        let stem = library_stem(&file_name, artist);
        prop_assert_eq!(stem, "free will");
    }
}
