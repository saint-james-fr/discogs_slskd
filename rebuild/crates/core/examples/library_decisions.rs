//! Apply the listening review's decisions: the file is the track the reviewer picked.
//!
//! The review page exports `{ "decisions": [...] }`; each `assign` says a file is the track at a position. This tool
//! turns those into the same moves the automatic reconciliation used — the file goes to its track, the file that was
//! there is swapped to the track that lost one (or that track is cleared), the file is renamed to `Title.ext`, its
//! title/track-number tags are written, and Rekordbox gets the new path and title.
//!
//! `keep` and `unknown` change nothing; `not-release` unfiles the file (it stays on disk). Dry run by default.
//!
//! Usage from `rebuild/`:
//! `cargo run -q -p dss-core --example library_decisions -- --store <db> --decisions <export.json> \
//!  --plan <plan.jsonl> --rekordbox-plan <rb.jsonl> --report <report.md> [--execute --confirm]`

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "an operator tool reports progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "an operator tool renames the files it was pointed at, backs the store up, and opens it"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use dss_core::library::{
    FileTagWriter, TagPatch, TagWriter, library_track_file_name, unique_file_name,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};

type BoxError = Box<dyn Error>;
const REPAIR: &str = "library_repairs";

#[derive(Debug, Deserialize)]
struct Export {
    #[serde(default)]
    decisions: Vec<Decision>,
}

#[derive(Debug, Deserialize)]
struct Decision {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    path: String,
    #[serde(rename = "decision")]
    verdict: String,
    assigned_position: Option<String>,
}

#[derive(Debug, Serialize)]
struct ReleasePlan {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    moves: Vec<Move>,
    clears: Vec<String>,
    tags: Vec<TagWrite>,
    skips: Vec<String>,
}

#[derive(Debug, Serialize)]
struct Move {
    position: String,
    title: String,
    /// The file's path before the move.
    file: String,
    /// Its new name.
    to: String,
    /// The file that was on the target track, swapped onto the file's old track.
    swap: Option<(String, String)>,
}

#[derive(Debug, Serialize)]
struct TagWrite {
    position: String,
    path: String,
    title: String,
}

#[derive(Debug, Serialize)]
struct RekordboxRow {
    folder: String,
    old_name: String,
    new_name: String,
    title: String,
}

#[derive(Debug, Clone)]
struct Track {
    position: String,
    title: String,
    filed: String,
}

fn main() -> Result<(), BoxError> {
    let args = Args::parse()?;
    let export: Export = serde_json::from_str(&std::fs::read_to_string(&args.decisions)?)?;
    let plans = plan(&args.store, &export.decisions)?;
    write_jsonl(&args.plan, &plans)?;
    let rekordbox: Vec<RekordboxRow> = plans.iter().flat_map(rekordbox_rows).collect();
    write_jsonl(&args.rekordbox_plan, &rekordbox)?;
    let report = summarise(&plans, export.decisions.len());
    std::fs::write(&args.report, &report)?;
    println!("{report}");
    if !args.execute {
        return Ok(());
    }
    if !args.confirm {
        return Err("refusing to write: pass --execute --confirm".into());
    }
    require_closed()?;
    apply(&args, &plans)?;
    Ok(())
}

fn plan(store: &Path, decisions: &[Decision]) -> Result<Vec<ReleasePlan>, BoxError> {
    let conn = Connection::open(store)?;
    let mut by_release: BTreeMap<i64, Vec<&Decision>> = BTreeMap::new();
    for decision in decisions {
        by_release
            .entry(decision.release)
            .or_default()
            .push(decision);
    }
    let mut out = Vec::new();
    for (release, rows) in by_release {
        let tracks = tracks_of(&conn, release)?;
        let mut plan = ReleasePlan {
            release,
            discogs: rows[0].discogs,
            artist: rows[0].artist.clone(),
            album: rows[0].album.clone(),
            moves: Vec::new(),
            clears: Vec::new(),
            tags: Vec::new(),
            skips: Vec::new(),
        };
        let by_position: BTreeMap<&str, &Track> = tracks
            .iter()
            .map(|track| (track.position.as_str(), track))
            .collect();
        let by_path: BTreeMap<&str, &Track> = tracks
            .iter()
            .filter(|track| !track.filed.is_empty())
            .map(|track| (track.filed.as_str(), track))
            .collect();
        let mut targets: BTreeSet<&str> = BTreeSet::new();
        let mut files: BTreeSet<&str> = BTreeSet::new();
        for row in &rows {
            match row.verdict.as_str() {
                "keep" | "unknown" => {}
                "not-release" => {
                    let Some(owner) = by_path.get(row.path.as_str()) else {
                        plan.skips
                            .push(format!("not-release {}: not filed here", row.path));
                        continue;
                    };
                    plan.clears.push(owner.position.clone());
                }
                "assign" => {
                    let Some(position) = &row.assigned_position else {
                        plan.skips.push(format!("assign {}: no position", row.path));
                        continue;
                    };
                    let Some(target) = by_position.get(position.as_str()) else {
                        plan.skips
                            .push(format!("assign {}: no track at {position}", row.path));
                        continue;
                    };
                    let Some(owner) = by_path.get(row.path.as_str()) else {
                        plan.skips
                            .push(format!("assign {}: not filed here", row.path));
                        continue;
                    };
                    if !Path::new(&row.path).exists() {
                        plan.skips
                            .push(format!("assign {}: file missing", row.path));
                        continue;
                    }
                    if !targets.insert(target.position.as_str()) {
                        plan.skips
                            .push(format!("two files assigned to {}", target.position));
                        continue;
                    }
                    if !files.insert(row.path.as_str()) {
                        plan.skips.push(format!("two decisions for {}", row.path));
                        continue;
                    }
                    let desired = library_track_file_name(&target.title, &row.path);
                    let Some(folder) = Path::new(&row.path).parent() else {
                        plan.skips.push(format!("assign {}: no folder", row.path));
                        continue;
                    };
                    let moved: BTreeSet<&str> = rows
                        .iter()
                        .filter(|row| row.verdict == "assign")
                        .map(|row| row.path.as_str())
                        .collect();
                    let final_path = unique_file_name(folder, &desired, |candidate| {
                        candidate.exists()
                            && candidate != Path::new(&row.path)
                            && !moved.contains(candidate.to_str().unwrap_or_default())
                    });
                    let to = final_path.to_string_lossy().into_owned();
                    if target.position == owner.position {
                        // Already the right track: only the name and the tags may change.
                        if to != row.path {
                            plan.moves.push(Move {
                                position: target.position.clone(),
                                title: target.title.clone(),
                                file: row.path.clone(),
                                to: to.clone(),
                                swap: None,
                            });
                        }
                        plan.tags.push(TagWrite {
                            position: target.position.clone(),
                            path: to,
                            title: target.title.clone(),
                        });
                        continue;
                    }
                    if !target.filed.is_empty() && !moved.contains(target.filed.as_str()) {
                        // The displaced file goes to the track that lost the assigned file.
                        plan.moves.push(Move {
                            position: target.position.clone(),
                            title: target.title.clone(),
                            file: row.path.clone(),
                            to: to.clone(),
                            swap: Some((owner.position.clone(), target.filed.clone())),
                        });
                    } else {
                        plan.moves.push(Move {
                            position: target.position.clone(),
                            title: target.title.clone(),
                            file: row.path.clone(),
                            to: to.clone(),
                            swap: None,
                        });
                        plan.clears.push(owner.position.clone());
                    }
                    plan.tags.push(TagWrite {
                        position: target.position.clone(),
                        path: to,
                        title: target.title.clone(),
                    });
                }
                other => plan
                    .skips
                    .push(format!("{}: unknown decision {other}", row.path)),
            }
        }
        // One clear per position, and a clear never cancels a move that keeps the file.
        plan.clears.sort();
        plan.clears.dedup();
        let moved_positions: BTreeSet<&str> =
            plan.moves.iter().map(|mov| mov.position.as_str()).collect();
        plan.clears
            .retain(|position| !moved_positions.contains(position.as_str()));
        if !plan.moves.is_empty() || !plan.clears.is_empty() || !plan.skips.is_empty() {
            out.push(plan);
        }
    }
    Ok(out)
}

fn tracks_of(conn: &Connection, release: i64) -> Result<Vec<Track>, BoxError> {
    let mut statement = conn.prepare(
        "SELECT position, title, COALESCE(filed_path, '')
         FROM tracks WHERE release_id = ?1 ORDER BY ordinal",
    )?;
    let rows = statement.query_map([release], |row| {
        Ok(Track {
            position: row.get(0)?,
            title: row.get(1)?,
            filed: row.get(2)?,
        })
    })?;
    let mut tracks = Vec::new();
    for row in rows {
        tracks.push(row?);
    }
    Ok(tracks)
}

fn rekordbox_rows(plan: &ReleasePlan) -> Vec<RekordboxRow> {
    plan.moves
        .iter()
        .map(|mov| RekordboxRow {
            folder: parent(&mov.file),
            old_name: name(&mov.file),
            new_name: name(&mov.to),
            title: mov.title.clone(),
        })
        .collect()
}

fn parent(path: &str) -> String {
    Path::new(path)
        .parent()
        .map(|folder| folder.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn name(path: &str) -> String {
    Path::new(path)
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

fn summarise(plans: &[ReleasePlan], decisions: usize) -> String {
    let moves = plans.iter().map(|plan| plan.moves.len()).sum::<usize>();
    let swaps = plans
        .iter()
        .flat_map(|plan| &plan.moves)
        .filter(|mov| mov.swap.is_some())
        .count();
    let clears = plans.iter().map(|plan| plan.clears.len()).sum::<usize>();
    let skips = plans.iter().map(|plan| plan.skips.len()).sum::<usize>();
    let mut out = String::new();
    let _ = writeln!(out, "# Listening-review decisions\n");
    let _ = writeln!(
        out,
        "{decisions} decision(s), {} release(s) affected: {moves} file move(s) ({swaps} with a swap), \
         {clears} track(s) cleared, {skips} skipped.\n",
        plans.len()
    );
    for plan in plans.iter().take(20) {
        let _ = writeln!(
            out,
            "## {} — {} — {}\n",
            plan.discogs
                .map_or_else(|| plan.release.to_string(), |id| id.to_string()),
            plan.artist,
            plan.album
        );
        for mov in &plan.moves {
            let _ = writeln!(
                out,
                "- {} {:?}: {} → {}",
                mov.position,
                mov.title,
                name(&mov.file),
                name(&mov.to)
            );
            if let Some((owner, displaced)) = &mov.swap {
                let _ = writeln!(out, "  - swapped {owner} ← {}", name(displaced));
            }
        }
        for clear in &plan.clears {
            let _ = writeln!(out, "- {clear}: cleared");
        }
        for skip in &plan.skips {
            let _ = writeln!(out, "- skipped: {skip}");
        }
    }
    out
}

fn require_closed() -> Result<(), BoxError> {
    let running = std::process::Command::new("pgrep")
        .args(["-x", "darksoulseek"])
        .output()
        .is_ok_and(|output| !output.stdout.is_empty());
    if running {
        return Err("the app is running; close it before applying decisions".into());
    }
    Ok(())
}

fn apply(args: &Args, plans: &[ReleasePlan]) -> Result<(), BoxError> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let backup = PathBuf::from(format!("{}.bak-decisions-{stamp}", args.store.display()));
    std::fs::copy(&args.store, &backup)?;
    for suffix in ["-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{suffix}", args.store.display()));
        if from.exists() {
            std::fs::copy(
                &from,
                PathBuf::from(format!("{}{suffix}", backup.display())),
            )?;
        }
    }
    println!("store backed up to {}", backup.display());
    let conn = Connection::open(&args.store)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    conn.execute(
        &format!(
            "CREATE TABLE IF NOT EXISTS {REPAIR} (
                id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,
                release_id INTEGER NOT NULL, position TEXT NOT NULL,
                old_title TEXT, new_title TEXT, old_path TEXT, new_path TEXT, note TEXT)"
        ),
        [],
    )?;
    let writer = FileTagWriter;
    let now = i64::try_from(stamp)?;
    let mut done = 0;
    let mut failures = Vec::new();
    for plan in plans {
        // Ids before any row moves: the file's current owner, and the displaced file's owner (the target).
        let mut ids: BTreeMap<&str, Option<i64>> = BTreeMap::new();
        for mov in &plan.moves {
            let id: Option<i64> = conn
                .query_row(
                    "SELECT filed_file_id FROM tracks WHERE release_id = ?1 AND filed_path = ?2",
                    rusqlite::params![plan.release, mov.file],
                    |row| row.get(0),
                )
                .ok()
                .flatten();
            ids.insert(mov.file.as_str(), id);
            if let Some((_, displaced)) = &mov.swap {
                let id: Option<i64> = conn
                    .query_row(
                        "SELECT filed_file_id FROM tracks WHERE release_id = ?1 AND filed_path = ?2",
                        rusqlite::params![plan.release, displaced],
                        |row| row.get(0),
                    )
                    .ok()
                    .flatten();
                ids.insert(displaced.as_str(), id);
            }
        }
        let mut release_failed = false;
        for mov in &plan.moves {
            if id_is_missing(&ids, &mov.file) {
                failures.push(format!(
                    "{}: no filed_file_id for {}",
                    mov.position, mov.file
                ));
                release_failed = true;
            }
            if let Some((_, displaced)) = &mov.swap
                && id_is_missing(&ids, displaced)
            {
                failures.push(format!(
                    "{}: no filed_file_id for {displaced}",
                    mov.position
                ));
                release_failed = true;
            }
        }
        if release_failed {
            continue;
        }
        for mov in &plan.moves {
            if mov.file == mov.to {
                continue;
            }
            if !Path::new(&mov.file).exists() && Path::new(&mov.to).exists() {
                continue;
            }
            if let Err(error) = std::fs::rename(&mov.file, &mov.to) {
                failures.push(format!("rename {} → {}: {error}", mov.file, mov.to));
                release_failed = true;
            }
        }
        if release_failed {
            continue;
        }
        for mov in &plan.moves {
            let Some(file_id) = ids.get(mov.file.as_str()).copied().flatten() else {
                continue;
            };
            let changed = conn
                .execute(
                    "UPDATE tracks SET filed_path = ?1, filed_file_id = ?2, outcome = 'filed'
                     WHERE release_id = ?3 AND position = ?4",
                    rusqlite::params![mov.to, file_id, plan.release, mov.position],
                )
                .unwrap_or(0);
            if changed != 1 {
                failures.push(format!("path {}: {changed} row(s)", mov.position));
                continue;
            }
            audit(
                &conn,
                now,
                "decision-path",
                plan.release,
                &mov.position,
                Some(&mov.title),
                Some(&mov.file),
                Some(&mov.to),
            )?;
            if let Some((owner, displaced)) = &mov.swap {
                let Some(displaced_id) = ids.get(displaced.as_str()).copied().flatten() else {
                    failures.push(format!("{owner}: no id for the swapped {displaced}"));
                    continue;
                };
                let changed = conn
                    .execute(
                        "UPDATE tracks SET filed_path = ?1, filed_file_id = ?2, outcome = 'filed'
                         WHERE release_id = ?3 AND position = ?4",
                        rusqlite::params![displaced, displaced_id, plan.release, owner],
                    )
                    .unwrap_or(0);
                if changed == 1 {
                    audit(
                        &conn,
                        now,
                        "decision-swap",
                        plan.release,
                        owner,
                        None,
                        Some(displaced),
                        Some(displaced),
                    )?;
                } else {
                    failures.push(format!("swap {owner}: {changed} row(s)"));
                }
            }
            done += 1;
        }
        for position in &plan.clears {
            let changed = conn
                .execute(
                    "UPDATE tracks SET filed_path = NULL, filed_file_id = NULL, outcome = 'missing'
                     WHERE release_id = ?1 AND position = ?2",
                    rusqlite::params![plan.release, position],
                )
                .unwrap_or(0);
            if changed != 1 {
                failures.push(format!("clear {position}: {changed} row(s)"));
                continue;
            }
            audit(
                &conn,
                now,
                "decision-clear",
                plan.release,
                position,
                None,
                None,
                None,
            )?;
            done += 1;
        }
        for tag in &plan.tags {
            let patch = TagPatch {
                title: Some(tag.title.clone()),
                track_number: Some(tag.position.clone()),
                ..TagPatch::default()
            };
            if let Err(error) = writer.apply(Path::new(&tag.path), &patch) {
                failures.push(format!("tag {}: {error}", tag.path));
                continue;
            }
            audit(
                &conn,
                now,
                "decision-tag",
                plan.release,
                &tag.position,
                Some(&tag.title),
                Some(&tag.path),
                Some(&tag.path),
            )?;
            done += 1;
        }
    }
    println!("{done} operation(s) applied");
    for failure in &failures {
        eprintln!("failed: {failure}");
    }
    if !failures.is_empty() {
        return Err(format!("{} operation(s) failed", failures.len()).into());
    }
    Ok(())
}

fn id_is_missing(ids: &BTreeMap<&str, Option<i64>>, path: &str) -> bool {
    ids.get(path).is_none_or(Option::is_none)
}

#[expect(
    clippy::too_many_arguments,
    reason = "one audit row has one column per fact"
)]
fn audit(
    conn: &Connection,
    now: i64,
    kind: &str,
    release: i64,
    position: &str,
    title: Option<&str>,
    old_path: Option<&str>,
    new_path: Option<&str>,
) -> Result<(), String> {
    conn.execute(
        &format!(
            "INSERT INTO {REPAIR} (at, kind, release_id, position, old_title, new_title, old_path, new_path, note)
             VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, 'listening-review decision')"
        ),
        rusqlite::params![now, kind, release, position, title, old_path, new_path],
    )
    .map_err(|error| format!("audit row {kind} {release}/{position}: {error}"))?;
    Ok(())
}

fn write_jsonl<T: Serialize>(path: &Path, rows: &[T]) -> Result<(), BoxError> {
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

struct Args {
    store: PathBuf,
    decisions: PathBuf,
    plan: PathBuf,
    rekordbox_plan: PathBuf,
    report: PathBuf,
    execute: bool,
    confirm: bool,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut decisions = None;
        let mut plan = PathBuf::from("/tmp/decisions-plan.jsonl");
        let mut rekordbox_plan = PathBuf::from("/tmp/decisions-rekordbox.jsonl");
        let mut report = PathBuf::from("/tmp/decisions-report.md");
        let mut execute = false;
        let mut confirm = false;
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
                "--decisions" => {
                    index += 1;
                    decisions = Some(PathBuf::from(value(index)?));
                }
                "--plan" => {
                    index += 1;
                    plan = PathBuf::from(value(index)?);
                }
                "--rekordbox-plan" => {
                    index += 1;
                    rekordbox_plan = PathBuf::from(value(index)?);
                }
                "--report" => {
                    index += 1;
                    report = PathBuf::from(value(index)?);
                }
                "--execute" => execute = true,
                "--confirm" => confirm = true,
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required")?,
            decisions: decisions.ok_or("--decisions is required")?,
            plan,
            rekordbox_plan,
            report,
            execute,
            confirm,
        })
    }
}
