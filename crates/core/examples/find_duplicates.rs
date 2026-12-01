//! Report duplicate copies in one library folder, using the same rule the Settings tool uses.
//!
//! Point it at a folder to see what `find_duplicates` would list, without needing the app's store: the release
//! artist is passed in, the file names give the rest.
//!
//! ```bash
//! cargo run -p dss-core --example find_duplicates -- "/path/to/Artist - Album" "Release Artist"
//! ```
//!
//! Nothing is deleted. This is the report.

use std::path::PathBuf;

use domain::{FileId, ReleaseId};
use dss_core::library::tools::{FiledTrack, duplicates};

/// One line out. An example is a tool, so writing to stdout is the point, but keep it in one place.
#[expect(
    clippy::print_stdout,
    reason = "this example exists to print the duplicates it found"
)]
fn report(line: &str) {
    println!("{line}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let folder = args.next().map(PathBuf::from).ok_or(
        "usage: find_duplicates <folder> [release artist]; the artist defaults to the folder name",
    )?;
    let artist = args.next().unwrap_or_else(|| {
        folder
            .file_name()
            .map(|name| {
                name.to_string_lossy()
                    .split(" - ")
                    .next()
                    .unwrap_or_default()
                    .to_owned()
            })
            .unwrap_or_default()
    });

    let mut tracks = Vec::new();
    for (index, entry) in std::fs::read_dir(&folder)?.enumerate() {
        let path = entry?.path();
        let visible = path
            .file_name()
            .is_some_and(|name| !name.to_string_lossy().starts_with('.'));
        if !path.is_file() || !visible {
            continue;
        }
        tracks.push(FiledTrack {
            release: ReleaseId(1),
            file: FileId(i64::try_from(index).unwrap_or(0)),
            title: path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .into_owned(),
            path,
            artist: artist.clone(),
            album: String::new(),
            position: String::new(),
            year: None,
            genres: Vec::new(),
            styles: Vec::new(),
            label: None,
            catalog_number: None,
            tagged_size: None,
            tagged_at: None,
        });
    }

    report(&format!("{} files in {}\n", tracks.len(), folder.display()));
    let found = duplicates(&tracks);
    if found.is_empty() {
        report("No duplicates.");
        return Ok(());
    }
    for group in &found {
        let how = if group.credited_variant {
            "credited name + same length"
        } else {
            "same library key"
        };
        report(&format!("{}  ({how})", group.title));
        for (position, file) in group.files.iter().enumerate() {
            let Some(track) = tracks.iter().find(|track| track.file == *file) else {
                continue;
            };
            let keep = if position == 0 { "keep  " } else { "extra " };
            report(&format!(
                "  {keep}{}",
                track.path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        report("");
    }
    report("Nothing was deleted: this is a report.");
    Ok(())
}
