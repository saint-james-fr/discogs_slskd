//! A fake library and store for trying Library Health — no live data, no imports.
//!
//! ```bash
//! cargo run -p dss-core --example seed_library_health_demo -- \
//!   /path/to/data /path/to/library
//! ```

use std::path::{Path, PathBuf};
use std::process::Command;

use domain::{Catalog, FileId, ReleaseBuilder, ReleaseId, TrackOutcome};
use dss_core::library::{FileTagWriter, TagWriter, patch_for_track};
use dss_core::store::open;
use dss_core::testing::save_release;

#[expect(
    clippy::disallowed_methods,
    reason = "the demo writes real FLAC files under a throwaway library folder"
)]
fn audio(path: &Path, secs: u32) -> Result<(), Box<dyn std::error::Error>> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let status = Command::new("ffmpeg")
        .args(["-v", "quiet", "-y", "-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:duration={secs}"))
        .args(["-c:a", "flac"])
        .arg(path)
        .status()?;
    if !status.success() {
        return Err(format!("ffmpeg could not write {}", path.display()).into());
    }
    Ok(())
}

#[expect(
    clippy::print_stdout,
    reason = "demo prints the seeded paths and what to try next"
)]
fn report(line: &str) {
    println!("{line}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = std::env::args().skip(1);
    let data = PathBuf::from(
        args.next()
            .ok_or("usage: seed_library_health_demo <data_dir> <library_dir>")?,
    );
    let library = PathBuf::from(
        args.next()
            .ok_or("usage: seed_library_health_demo <data_dir> <library_dir>")?,
    );
    let album = library.join("Broadcast - Tender Buttons");
    let gu = library.join("GU EP - Glenn Underground");
    let paper_girl = album.join("01. Paper Girl.flac");
    let microscopic = album.join("Microscopic.flac");
    let duplicate = album.join("1. Broadcast - Paper Girl.flac");
    let orphan = album.join("03 Three.flac");
    let extra = album.join("extra.flac");
    let bonus = album.join("99 Bonus Rip.flac");
    let spare = album.join("Spare Take.flac");
    let gu_rip = gu.join("01 Rip.flac");

    for path in [
        &paper_girl,
        &microscopic,
        &duplicate,
        &orphan,
        &extra,
        &bonus,
        &spare,
        &gu_rip,
    ] {
        audio(path, 3)?;
    }
    #[expect(
        clippy::disallowed_methods,
        reason = "demo seeds junk cover art on disk"
    )]
    {
        std::fs::write(album.join("cover.jpg"), b"demo-cover")?;
    }

    let catalog = Catalog {
        artist: "Broadcast".into(),
        title: "Tender Buttons".into(),
        ..Catalog::default()
    };
    let tags = |title: &str, position: &str| {
        patch_for_track(&catalog.artist, &catalog.title, &catalog, position, title)
    };
    FileTagWriter.apply(
        &paper_girl,
        &patch_for_track(&catalog.artist, &catalog.title, &catalog, "A1", "Wrong Tag"),
    )?;
    FileTagWriter.apply(
        &microscopic,
        &patch_for_track(&catalog.artist, &catalog.title, &catalog, "A2", "Wrong Tag"),
    )?;
    FileTagWriter.apply(&duplicate, &tags("Paper Girl", "A4"))?;

    let mut release = ReleaseBuilder::new(ReleaseId(1))
        .catalog(catalog)
        .tracks(&["A1", "A2", "A3", "A4"])
        .track_title("A1", "Paper Girl")
        .track_title("A2", "Microscopic")
        .track_title("A3", "Three")
        .track_title("A4", "Paper Girl")
        .filed("A1", FileId(1))
        .filed("A2", FileId(2))
        .filed("A4", FileId(3))
        .build()?;

    let ghost = album.join("Ghost.flac");
    let paths = [("A1", paper_girl.clone()), ("A2", ghost), ("A4", duplicate)];
    for track in &mut release.tracks {
        let TrackOutcome::Filed { path, .. } = &mut track.outcome else {
            continue;
        };
        if let Some((_, file)) = paths
            .iter()
            .find(|(position, _)| track.position.0 == *position)
        {
            *path = file.to_string_lossy().into_owned();
        }
    }

    let store = data.join("app.db");
    let conn = open(&store)?;
    save_release(&conn, None, &release)?;

    report(&format!("Seeded release 1 in {}", store.display()));
    report(&format!("Library files under {}", album.display()));
    report(&format!(
        "Orphan album folder (no filed tracks): {}",
        gu.display()
    ));
    report(
        "Scan Maintenance: broken (A2 ghost path), rescue (A3), tag wrong (Microscopic untracked), untracked+extra, orphans (GU), dupes (A1/A4 credited), bulk plan.",
    );
    Ok(())
}
