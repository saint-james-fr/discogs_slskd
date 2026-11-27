//! Per-release alignment: which file actually holds which track, decided by the file's own name.
//!
//! The library audit showed three kinds of disagreement, and they need different repairs. The decisive one is the
//! **swap**: the files are right and the store's `filed_path` assignment is wrong (Scan 7: file 03 holds Discogs's
//! B2, file 04 holds B1). A rename would freeze that error; the repair has to move the files to their tracks.
//!
//! This tool reads the store (read-only) and the audit JSONL (for each file's length), and for every release matches
//! each track title to the file whose name carries it, uniquely on both sides. It writes one JSONL row per release
//! and a summary:
//!
//! - `identity` — every track's current file is the one its title names; only the file name may need normalizing.
//! - `permutation` — the right files are all there but assigned to the wrong positions (a swap/reorder).
//! - `partial` — some tracks match, some do not; nothing is moved automatically.
//! - `none` — no file name carries a track title.
//!
//! Durations from the store are compared when both sides have one, as a second opinion on a permutation.
//!
//! Usage from `rebuild/`:
//! `cargo run -q -p dss-core --example library_align -- --store <db> --audit <audit.jsonl> --out <align.jsonl> \
//!  --summary <summary.md>`

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "an operator tool reports progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "an operator tool reads the store it was given and writes its report"
)]

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use domain::search::verified_match;
use dss_core::store::open_read_only;
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

type BoxError = Box<dyn Error>;

#[derive(Debug, Deserialize)]
struct AuditRow {
    path: String,
    length_ms: Option<u64>,
}

#[derive(Debug, Serialize)]
struct Row {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    class: &'static str,
    assigned: usize,
    tracks: usize,
    /// Whether the store's durations support the assignment when a permutation is proposed.
    duration_supports: Option<bool>,
    lines: Vec<Line>,
}

#[derive(Debug, Serialize)]
struct Line {
    position: String,
    title: String,
    current_path: String,
    assigned_path: Option<String>,
    /// The file name says the title.
    named: bool,
    /// Store duration and file length, for a second opinion.
    discogs_ms: Option<i64>,
    file_ms: Option<u64>,
}

#[derive(Debug, Clone)]
struct Track {
    position: String,
    title: String,
    path: String,
    discogs_ms: Option<i64>,
}

fn main() -> Result<(), BoxError> {
    let args = Args::parse()?;
    let lengths = read_lengths(&args.audit)?;
    let conn = open_read_only(&args.store)?;
    let releases = load(&conn)?;
    eprintln!("aligning {} release(s)", releases.len());
    let mut rows = Vec::new();
    for (index, (release, discogs, artist, album, tracks)) in releases.into_iter().enumerate() {
        if index % 200 == 0 {
            eprintln!("  ... {index}");
        }
        rows.push(align(release, discogs, &artist, &album, &tracks, &lengths));
    }
    write_jsonl(&args.out, &rows)?;
    let summary = summarise(&rows);
    std::fs::write(&args.summary, &summary)?;
    println!("{summary}");
    println!("wrote {} release(s) to {}", rows.len(), args.out.display());
    Ok(())
}

fn read_lengths(path: &Path) -> Result<BTreeMap<String, u64>, BoxError> {
    let body = std::fs::read_to_string(path)?;
    let mut lengths = BTreeMap::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        let row: AuditRow = serde_json::from_str(line)?;
        if let Some(length) = row.length_ms {
            lengths.insert(row.path, length);
        }
    }
    Ok(lengths)
}

type ReleaseRow = (i64, Option<i64>, String, String, Vec<Track>);

fn load(conn: &Connection) -> Result<Vec<ReleaseRow>, BoxError> {
    let sql = "SELECT t.release_id, r.discogs_id, r.artist, r.title, t.position, t.title,
                      t.filed_path, t.duration_ms
               FROM tracks t JOIN releases r ON r.id = t.release_id
               WHERE t.outcome = 'filed' AND t.filed_path IS NOT NULL AND t.filed_path <> ''
               ORDER BY t.release_id, t.ordinal";
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map([], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, Option<i64>>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
            row.get::<_, String>(4)?,
            row.get::<_, String>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, Option<i64>>(7)?,
        ))
    })?;
    let mut releases: Vec<ReleaseRow> = Vec::new();
    for row in rows {
        let (release, discogs, artist, album, position, title, path, discogs_ms) = row?;
        match releases.last_mut() {
            Some((id, _, _, _, tracks)) if *id == release => tracks.push(Track {
                position,
                title,
                path,
                discogs_ms,
            }),
            _ => releases.push((
                release,
                discogs,
                artist,
                album,
                vec![Track {
                    position,
                    title,
                    path,
                    discogs_ms,
                }],
            )),
        }
    }
    Ok(releases)
}

fn align(
    release: i64,
    discogs: Option<i64>,
    artist: &str,
    album: &str,
    tracks: &[Track],
    lengths: &BTreeMap<String, u64>,
) -> Row {
    // For each track, the files whose own name verifies as its title. This is the app's own matcher (a long shared
    // run plus the artist prefix stripped), so a name that carries a note or the release prefix still pairs.
    let mut candidates: Vec<Vec<usize>> = Vec::with_capacity(tracks.len());
    for track in tracks {
        candidates.push(
            tracks
                .iter()
                .enumerate()
                .filter(|(_, file)| {
                    verified_match(&file.path, &track.title, Some(artist), None, None)
                })
                .map(|(index, _)| index)
                .collect(),
        );
    }
    let mut assigned: Vec<Option<usize>> = vec![None; tracks.len()];
    for (track_index, files) in candidates.iter().enumerate() {
        if files.len() != 1 {
            continue;
        }
        let file = files[0];
        // Unique on the file side too: no other title names this file.
        if candidates
            .iter()
            .enumerate()
            .filter(|(index, _)| *index != track_index)
            .any(|(_, other)| other.contains(&file))
        {
            continue;
        }
        assigned[track_index] = Some(file);
    }
    let assigned_count = assigned.iter().filter(|file| file.is_some()).count();
    let identity = assigned
        .iter()
        .enumerate()
        .all(|(index, file)| file.is_none_or(|file| file == index));
    let class = if assigned_count == 0 {
        "none"
    } else if assigned_count < tracks.len() {
        if identity { "identity" } else { "partial" }
    } else if identity {
        "identity"
    } else {
        "permutation"
    };
    let duration_supports = if class == "permutation" {
        let assigned_error: i64 = tracks
            .iter()
            .zip(&assigned)
            .filter_map(|(track, file)| {
                let file = (*file)?;
                let track_ms = track.discogs_ms?;
                let file_ms = lengths.get(&tracks[file].path)?;
                Some((i64::try_from(*file_ms).ok()? - track_ms).abs())
            })
            .sum();
        let identity_error: i64 = tracks
            .iter()
            .filter_map(|track| {
                let track_ms = track.discogs_ms?;
                let file_ms = lengths.get(&track.path)?;
                Some((i64::try_from(*file_ms).ok()? - track_ms).abs())
            })
            .sum();
        Some(assigned_error <= identity_error)
    } else {
        None
    };
    Row {
        release,
        discogs,
        artist: artist.to_owned(),
        album: album.to_owned(),
        class,
        assigned: assigned_count,
        tracks: tracks.len(),
        duration_supports,
        lines: tracks
            .iter()
            .enumerate()
            .map(|(index, track)| Line {
                position: track.position.clone(),
                title: track.title.clone(),
                current_path: track.path.clone(),
                assigned_path: assigned[index].map(|file| tracks[file].path.clone()),
                named: assigned[index].is_some_and(|file| file == index),
                discogs_ms: track.discogs_ms,
                file_ms: lengths.get(&track.path).copied(),
            })
            .collect(),
    }
}

fn file_name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn write_jsonl(path: &Path, rows: &[Row]) -> Result<(), BoxError> {
    let mut body = String::new();
    for row in rows {
        body.push_str(&serde_json::to_string(row)?);
        body.push('\n');
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, body)?;
    Ok(())
}

fn summarise(rows: &[Row]) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for row in rows {
        *counts.entry(row.class).or_default() += 1;
    }
    let mut out = String::new();
    let _ = writeln!(out, "# Per-release alignment\n");
    let _ = writeln!(out, "| class | releases |\n|---|---|");
    for class in ["identity", "permutation", "partial", "none"] {
        let _ = writeln!(
            out,
            "| `{class}` | {} |",
            counts.get(class).copied().unwrap_or(0)
        );
    }
    let unsupported = rows
        .iter()
        .filter(|row| row.class == "permutation" && row.duration_supports == Some(false))
        .count();
    let _ = writeln!(
        out,
        "\nPermutations where the store's durations do not support the name alignment: {unsupported}."
    );
    for row in rows
        .iter()
        .filter(|row| row.class == "permutation")
        .take(15)
    {
        let _ = writeln!(
            out,
            "\n## {} — {} — {}\n",
            row.discogs
                .map_or_else(|| row.release.to_string(), |id| id.to_string()),
            row.artist,
            row.album
        );
        for line in &row.lines {
            let _ = writeln!(
                out,
                "- {} {:?}: {} → {}",
                line.position,
                line.title,
                file_name(&line.current_path),
                line.assigned_path
                    .as_deref()
                    .map_or_else(|| "-".to_owned(), file_name)
            );
        }
    }
    out
}

struct Args {
    store: PathBuf,
    audit: PathBuf,
    out: PathBuf,
    summary: PathBuf,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut audit = None;
        let mut out = PathBuf::from("/tmp/library-align.jsonl");
        let mut summary = PathBuf::from("/tmp/library-align-summary.md");
        let mut index = 0;
        while index < argv.len() {
            let flag = argv[index].as_str();
            let value = |at: usize| -> Result<&String, BoxError> {
                argv.get(at)
                    .ok_or_else(|| format!("{flag} needs a value").into())
            };
            match flag {
                "--store" => {
                    index += 1;
                    store = Some(PathBuf::from(value(index)?));
                }
                "--audit" => {
                    index += 1;
                    audit = Some(PathBuf::from(value(index)?));
                }
                "--out" => {
                    index += 1;
                    out = PathBuf::from(value(index)?);
                }
                "--summary" => {
                    index += 1;
                    summary = PathBuf::from(value(index)?);
                }
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required")?,
            audit: audit.ok_or("--audit is required (the library_audit JSONL)")?,
            out,
            summary,
        })
    }
}
