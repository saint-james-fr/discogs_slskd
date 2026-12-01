//! One-off, run on mele on 2026-11-21: how long the tagging pass takes per file on the home server.
//!
//! Reads the store read-only, rewrites the first `N` filed paths from `/Volumes/storage` to `/mnt/storage`,
//! and runs the tag writer over them. Nothing in the store is written.
//!
//! ```bash
//! cargo run -p dss-core --example bench_mele -- <store app.db> [N]
//! ```
//!
//! Historical snapshot of the 2026-11-22 pass; re-check the `tools` API before running it again.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::Instant;
use dss_core::library::tools::{FiledTrack, Plan, Renaming, apply_all, plan_for};
use dss_core::library::{FileTagWriter, StdLibraryFs};

fn main() {
    let db = std::env::args().nth(1).unwrap();
    let n: usize = std::env::args().nth(2).and_then(|s| s.parse().ok()).unwrap_or(40);
    let ro = dss_core::store::open_read_only(Path::new(&db)).unwrap();
    let mut tracks: Vec<FiledTrack> = dss_core::library::tools::filed_tracks(&ro).unwrap();
    drop(ro);
    for t in tracks.iter_mut() {
        if let Ok(rest) = t.path.strip_prefix("/Volumes/storage") {
            t.path = PathBuf::from("/mnt/storage").join(rest);
        }
    }
    let sample: Vec<&FiledTrack> = tracks.iter().take(n).collect();
    let plans: Vec<(&FiledTrack, Plan)> = sample.iter().map(|t| {
        let folder = t.path.parent().unwrap_or(&t.path).to_path_buf();
        (*t, plan_for(t, &folder))
    }).collect();
    let start = Instant::now();
    let a = apply_all(&StdLibraryFs, &FileTagWriter, &plans, &[], &HashSet::new(), Renaming::Never);
    let e = start.elapsed();
    println!("tagged {} of {} in {:?} ({:.1} ms/file)", a.tagged, n, e, e.as_millis() as f64 / n as f64);
}
