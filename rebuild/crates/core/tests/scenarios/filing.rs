//! M3 story 6.4: `Artist - Album/` naming and clash suffix (`filing_names_and_clashes`).

use std::collections::HashSet;
use std::path::PathBuf;

use domain::ReleaseId;
use dss_core::library::{pick_album_folder, unique_file_name};

#[test]
fn filing_names_and_clashes() {
    let library = PathBuf::from("/music/library");
    let first = pick_album_folder(
        &library,
        "Broadcast",
        "Tender Buttons",
        ReleaseId(1),
        None,
        &HashSet::new(),
    );
    assert_eq!(first, library.join("Broadcast - Tender Buttons"));

    let mut claimed = HashSet::new();
    claimed.insert(first.clone());
    let second = pick_album_folder(
        &library,
        "Broadcast",
        "Tender Buttons",
        ReleaseId(2),
        None,
        &claimed,
    );
    assert_eq!(second, library.join("Broadcast - Tender Buttons [2]"));

    let taken = first.join("01 Track.flac");
    let clash = unique_file_name(&first, "01 Track.flac", |path| path == taken.as_path());
    assert_eq!(clash, first.join("01 Track (2).flac"));
}
