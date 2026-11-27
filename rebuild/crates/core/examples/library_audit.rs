//! The library's own audit: does each filed file agree with the store, its file name and its embedded tags?
//!
//! This is the evidence the title/name/tag repair runs on. For every filed track it compares three things that can
//! each be wrong: the store's title (`tracks.title`), the file's name in the library (`Title.ext`), and the file's own
//! `TITLE` tag. It also reads `TRACKNUMBER` and the audio duration, so a swapped pair can be reasoned about later.
//!
//! A one-shot operator tool: it reads the store (read-only) and the files, and writes a JSONL report plus a summary.
//! It changes nothing. The class of each row is the action the repair would take:
//!
//! - `agree` — all three say the same thing.
//! - `name_wrong` — the store and the tag agree; the file name is the odd one out (rename to the tag title).
//! - `title_wrong` — the tag and the name agree; the store is the odd one out (fix the title).
//! - `tag_wrong` — the store and the name agree; the tag is the odd one out (rewrite the tag).
//! - `no_title_tag` — the file carries no title at all (write one from the store).
//! - `disagree` — no two agree; a person has to look.
//! - `missing_file` / `unreadable` — nothing can be said.
//!
//! Usage, from `rebuild/`:
//! `cargo run -q -p dss-core --example library_audit -- --store <db> --out <report.jsonl> --summary <summary.md>`
//! `[--limit N] [--workers N]`

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "an operator audit reports progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "an operator audit reads the files it was pointed at and writes its report"
)]

use std::collections::BTreeMap;
use std::error::Error;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

use domain::search::{library_stem, normalize_for_match};
use dss_core::library::library_track_file_name;
use dss_core::store::open_read_only;
use lofty::config::ParseOptions;
use lofty::file::{AudioFile as _, TaggedFileExt as _};
use lofty::prelude::{Accessor, ItemKey};
use lofty::probe::Probe;
use rusqlite::Connection;
use serde::Serialize;

type BoxError = Box<dyn Error>;

#[derive(Debug, Serialize)]
struct Row {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    position: String,
    stored: String,
    tag: Option<String>,
    tag_track: Option<String>,
    name: String,
    /// The file's stem folded without any stripping: a name that is exactly the title must compare equal even when
    /// the title ends in a number ("Climax V 1.1") or a counter-like word.
    raw_name: String,
    file: String,
    path: String,
    class: &'static str,
    /// The title a rename or a store fix would write, when the class names one.
    proposed: Option<String>,
    /// A name the rename would collide with, when another file already holds it.
    conflict: Option<String>,
    /// Whether this position was changed by an applied title repair (`title_repairs`).
    repaired_by_us: bool,
    /// File length, for comparing a swapped pair against Discogs durations later.
    length_ms: Option<u64>,
    discogs_length_ms: Option<i64>,
    note: Option<String>,
}

#[derive(Debug, Clone)]
struct Track {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    position: String,
    stored: String,
    path: String,
    discogs_length_ms: Option<i64>,
    repaired_by_us: bool,
}

fn main() -> Result<(), BoxError> {
    let args = Args::parse()?;
    let conn = open_read_only(&args.store)?;
    let tracks = load(&conn)?;
    let total = tracks.len().min(args.limit.unwrap_or(usize::MAX));
    eprintln!(
        "auditing {total} filed file(s) with {} worker(s)",
        args.workers
    );

    let rows = audit(&tracks[..total], args.workers);
    write_jsonl(&args.out, &rows)?;
    let summary = summarise(&rows);
    std::fs::write(&args.summary, &summary)?;
    println!("{summary}");
    println!(
        "wrote {} rows to {} and {}",
        rows.len(),
        args.out.display(),
        args.summary.display()
    );
    Ok(())
}

impl Row {
    const CLASSES: [&'static str; 8] = [
        "agree",
        "name_wrong",
        "title_wrong",
        "tag_wrong",
        "no_title_tag",
        "disagree",
        "missing_file",
        "unreadable",
    ];
}

fn load(conn: &Connection) -> Result<Vec<Track>, BoxError> {
    let sql = "SELECT t.release_id, r.discogs_id, r.artist, r.title, t.position, t.title,
                      t.filed_path, t.duration_ms,
                      EXISTS (SELECT 1 FROM title_repairs p
                              WHERE p.release_id = t.release_id AND p.position = t.position)
               FROM tracks t JOIN releases r ON r.id = t.release_id
               WHERE t.outcome = 'filed' AND t.filed_path IS NOT NULL AND t.filed_path <> ''
               ORDER BY t.release_id, t.ordinal";
    let mut statement = conn.prepare(sql)?;
    let rows = statement.query_map([], |row| {
        Ok(Track {
            release: row.get(0)?,
            discogs: row.get(1)?,
            artist: row.get(2)?,
            album: row.get(3)?,
            position: row.get(4)?,
            stored: row.get(5)?,
            path: row.get(6)?,
            discogs_length_ms: row.get(7)?,
            repaired_by_us: row.get(8)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

fn audit(tracks: &[Track], workers: usize) -> Vec<Row> {
    let workers = workers.max(1).min(tracks.len().max(1));
    let chunk = tracks.len().div_ceil(workers);
    let mut rows = std::thread::scope(|scope| {
        let handles: Vec<_> = tracks
            .chunks(chunk)
            .map(|slice| {
                scope.spawn(move || {
                    let mut out = Vec::with_capacity(slice.len());
                    for (index, track) in slice.iter().enumerate() {
                        out.push(audit_one(track));
                        if index % 500 == 0 {
                            eprintln!("  ... {index}");
                        }
                    }
                    out
                })
            })
            .collect();
        handles
            .into_iter()
            .flat_map(|handle| handle.join().unwrap_or_default())
            .collect::<Vec<_>>()
    });
    rows.sort_by_key(|row| (row.release, row.position.clone()));
    rows
}

fn audit_one(track: &Track) -> Row {
    let path = Path::new(&track.path);
    let name = library_stem(&track.path, Some(&track.artist));
    let file = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_default()
        .to_owned();
    let stem = file_name_of(&track.path);
    let raw_name = normalize_for_match(&stem);
    let mut row = Row {
        release: track.release,
        discogs: track.discogs,
        artist: track.artist.clone(),
        album: track.album.clone(),
        position: track.position.clone(),
        stored: track.stored.clone(),
        tag: None,
        tag_track: None,
        name: name.clone(),
        raw_name,
        file,
        path: track.path.clone(),
        class: "unreadable",
        proposed: None,
        conflict: None,
        repaired_by_us: track.repaired_by_us,
        length_ms: None,
        discogs_length_ms: track.discogs_length_ms,
        note: None,
    };
    if !exists_with_retry(path) {
        row.class = "missing_file";
        return row;
    }
    let tags = match read_tags(path) {
        Ok(tags) => tags,
        Err(error) => {
            row.note = Some(error);
            row.class = "unreadable";
            return row;
        }
    };
    row.tag.clone_from(&tags.title);
    row.tag_track.clone_from(&tags.track);
    row.length_ms = tags.length_ms;
    let Some(tag) = tags.title else {
        row.class = "no_title_tag";
        row.proposed = Some(track.stored.clone());
        return row;
    };
    let stored = normalize_for_match(&track.stored);
    let tag_norm = normalize_for_match(&tag);
    // Two accepted spellings of "the file's title": its exact stem, and the stem with a position/artist/counter
    // prefix removed. A title that ends in a number ("Climax V 1.1", "Majestic 12") only survives the first.
    let names_file = |value: &str| value == name || value == row.raw_name;
    let (class, proposed) = if stored == tag_norm && names_file(&tag_norm) {
        ("agree", None)
    } else if stored == tag_norm {
        let target = library_track_file_name(&tag, &track.path);
        let folder = path.parent().map(Path::to_owned).unwrap_or_default();
        let target_path = folder.join(&target);
        if target_path.exists() {
            row.conflict = Some(target.clone());
        }
        ("name_wrong", Some(target))
    } else if names_file(&tag_norm) {
        ("title_wrong", Some(tag.clone()))
    } else if names_file(&stored) {
        ("tag_wrong", Some(track.stored.clone()))
    } else {
        ("disagree", None)
    };
    row.class = class;
    row.proposed = proposed;
    row
}

struct Tags {
    title: Option<String>,
    track: Option<String>,
    length_ms: Option<u64>,
}

/// SMB answers a `stat` with "not found" on a dropped connection sometimes; three tries over a second tell a
/// missing file from a blip.
fn exists_with_retry(path: &Path) -> bool {
    for attempt in 0..3 {
        if path.exists() {
            return true;
        }
        if attempt < 2 {
            std::thread::sleep(std::time::Duration::from_millis(300));
        }
    }
    false
}

/// The file's name without its folder or extension, as the peer wrote it.
fn file_name_of(path: &str) -> String {
    let name = Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.rsplit_once('.')
        .map(|(stem, _)| stem.to_owned())
        .unwrap_or(name)
}

fn read_tags(path: &Path) -> Result<Tags, String> {
    let tagged = Probe::open(path)
        .map_err(|error| error.to_string())?
        .options(ParseOptions::new().read_cover_art(false))
        .read()
        .map_err(|error| error.to_string())?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    let title = tag.and_then(Accessor::title).map(|title| title.to_string());
    let track = tag.and_then(|tag| {
        tag.get_string(ItemKey::TrackNumber)
            .map(str::to_owned)
            .or_else(|| tag.track().map(|number| number.to_string()))
    });
    let length_ms = u64::try_from(tagged.properties().duration().as_millis()).ok();
    Ok(Tags {
        title,
        track,
        length_ms,
    })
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
    let _ = writeln!(out, "# Library audit\n");
    let _ = writeln!(out, "{} filed file(s) read.\n", rows.len());
    let _ = writeln!(out, "| class | files |\n|---|---|");
    for class in Row::CLASSES {
        let count = counts.get(class).copied().unwrap_or(0);
        if count > 0 {
            let _ = writeln!(out, "| `{class}` | {count} |");
        }
    }
    let conflicts = rows.iter().filter(|row| row.conflict.is_some()).count();
    let repaired = rows.iter().filter(|row| row.repaired_by_us).count();
    let track_mismatch = rows
        .iter()
        .filter(|row| {
            row.tag_track
                .as_deref()
                .is_some_and(|tag| position_key(tag) != position_key(&row.position))
        })
        .count();
    let _ = writeln!(
        out,
        "\nRename conflicts: {conflicts}. Files at a position an applied repair changed: {repaired}. \
         Files whose TRACKNUMBER disagrees with the stored position: {track_mismatch}.\n"
    );

    for class in [
        "name_wrong",
        "title_wrong",
        "tag_wrong",
        "disagree",
        "missing_file",
        "unreadable",
    ] {
        let examples: Vec<&Row> = rows
            .iter()
            .filter(|row| row.class == class)
            .take(15)
            .collect();
        if examples.is_empty() {
            continue;
        }
        let _ = writeln!(
            out,
            "\n## {class} ({} total, first {} shown)\n",
            counts.get(class).copied().unwrap_or(0),
            examples.len()
        );
        for row in examples {
            let _ = writeln!(
                out,
                "- `{}` — position {}: stored {:?}, tag {:?}, name {:?}{}",
                row.path,
                row.position,
                row.stored,
                row.tag,
                row.name,
                row.proposed
                    .as_ref()
                    .map(|proposed| format!(" → {proposed:?}"))
                    .unwrap_or_default()
            );
        }
    }
    out
}

/// The letter and number of a position, so "A1", "1" and "a01" compare equal.
fn position_key(position: &str) -> (Option<char>, Option<u32>) {
    let lower = position.trim().to_ascii_lowercase();
    let letter = lower.chars().find(char::is_ascii_alphabetic);
    let digits: String = lower.chars().filter(char::is_ascii_digit).collect();
    (letter, digits.parse().ok())
}

struct Args {
    store: PathBuf,
    out: PathBuf,
    summary: PathBuf,
    limit: Option<usize>,
    workers: usize,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut out = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/reports/library-audit.jsonl"
        ));
        let mut summary = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../docs/reports/library-audit-summary.md"
        ));
        let mut limit = None;
        let mut workers = 8;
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
                "--out" => {
                    index += 1;
                    out = PathBuf::from(value(index)?);
                }
                "--summary" => {
                    index += 1;
                    summary = PathBuf::from(value(index)?);
                }
                "--limit" => {
                    index += 1;
                    limit = Some(value(index)?.parse()?);
                }
                "--workers" => {
                    index += 1;
                    workers = value(index)?.parse()?;
                }
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required (a read-only copy is fine)")?,
            out,
            summary,
            limit,
            workers,
        })
    }
}
