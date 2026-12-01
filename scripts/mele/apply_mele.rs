//! One-off, run on mele on 2026-11-21/22: the library tagging / duplicate / rename pass.
//!
//! The store records the Mac's mount (`/Volumes/storage`); on mele the same share is `/mnt/storage`, and the
//! database paths are rewritten in memory before the pass. Dry run unless the second argument is `apply`.
//!
//! ```bash
//! cargo run -p dss-core --example apply_mele -- <store app.db>            # remap + plan
//! cargo run -p dss-core --example apply_mele -- <store app.db> apply      # write tags, delete listed copies, settle
//! ```
//!
//! This is a historical snapshot of the 2026-11-22 pass, not a maintained command. It targeted the
//! `dss_core::library::tools` API of that day; re-read `crates/core/src/library/tools.rs` before running it
//! again. The maintained path for repaired titles is `crates/core/examples/title_repair/`.

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use dss_core::library::tools::{
    FiledTrack, Plan, Renaming, apply_all, filed_tracks, plan_for, scan_folder, settle_rows,
};
use dss_core::library::{FileTagWriter, StdLibraryFs};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let db = std::env::args().nth(1).expect("db");
    let apply = std::env::args().nth(2).as_deref() == Some("apply");
    // The DB stores the path the Mac sees; on this host the share is mounted elsewhere.
    let from = std::env::args().nth(3).unwrap_or_else(|| "/Volumes/storage".into());
    let to = std::env::args().nth(4).unwrap_or_else(|| "/mnt/storage".into());

    let ro = dss_core::store::open_read_only(Path::new(&db))?;
    let mut tracks: Vec<FiledTrack> = filed_tracks(&ro)?;
    drop(ro);

    let remapped = tracks.iter_mut().filter(|t| {
        t.path.starts_with(&from)
    }).map(|t| {
        let rest = t.path.strip_prefix(&from).unwrap_or(Path::new("")).to_path_buf();
        t.path = Path::new(&to).join(rest);
    }).count();
    println!("remapped {remapped} of {} paths ({} -> {})", tracks.len(), from, to);

    let mut by: std::collections::BTreeMap<PathBuf, Vec<&FiledTrack>> = Default::default();
    for t in &tracks {
        by.entry(t.path.parent().unwrap_or(&t.path).to_path_buf()).or_default().push(t);
    }
    let mut candidates = Vec::new();
    let mut plans: Vec<(&FiledTrack, Plan)> = Vec::new();
    for (folder, known) in &by {
        candidates.extend(scan_folder(&StdLibraryFs, folder, known).candidates);
        for t in known {
            plans.push((t, plan_for(t, folder)));
        }
    }
    println!("folders {} tracks {} candidates {}", by.len(), tracks.len(), candidates.len());
    if !apply {
        println!("dry run");
        return Ok(());
    }

    let listed: HashSet<PathBuf> = candidates.iter().map(|c| c.path.clone()).collect();
    let applied = apply_all(&StdLibraryFs, &FileTagWriter, &plans, &candidates, &listed, Renaming::Never);
    println!("tagged {} deleted {} moved {} failed {}",
        applied.tagged, applied.deleted, applied.moved, applied.failed.len());
    for f in applied.failed.iter().take(8) { println!("  FAIL {f}"); }

    let mut w = dss_core::store::open(Path::new(&db))?;
    let tx = w.transaction()?;
    let deleted: Vec<_> = candidates.iter().filter(|c| !c.path.exists()).cloned().collect();
    let n = settle_rows(&tx, &applied.renamed, &deleted, &applied.tagged_files, 0)?;
    tx.commit()?;
    println!("settled {n} rows");
    Ok(())
}
