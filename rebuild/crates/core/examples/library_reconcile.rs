//! Reconcile the partial folders: a file the release's names say belongs to another track is moved to it.
//!
//! The audit's remaining `name_wrong` rows split in three. The 401 with no name evidence need a person. The rest are
//! files parked under the wrong track: Boo Williams' *Tree Of Life* sits on B1 (Discogs's *Teckno Drome*) while B2,
//! its title, has no file. The alignment now knows every track of the release, including the ones without a file, so
//! the file can be moved to the track whose name it carries; the track that loses it becomes missing, the file is
//! renamed to `Title.ext`, its title and track-number tags are written, and Rekordbox gets the new path and title.
//!
//! Only releases with at least one file whose name names a different track are considered. Dry run by default;
//! `--execute --confirm` backs the store up and audits every operation in `library_repairs`.
//!
//! Usage from `rebuild/`:
//! `cargo run -q -p dss-core --example library_reconcile -- --store <db> --align <align.jsonl> --plan <plan.jsonl> \
//!  --rekordbox-plan <rb.jsonl> --report <report.md> [--execute --confirm]`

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
struct AlignRow {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    lines: Vec<AlignLine>,
}

#[derive(Debug, Deserialize)]
struct AlignLine {
    position: String,
    title: String,
    current_path: String,
    assigned_path: Option<String>,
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
    /// The file's path before the move, as the store has it.
    file: String,
    /// The target track's current path (empty when it had no file).
    from: String,
    to: String,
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

fn main() -> Result<(), BoxError> {
    let args = Args::parse()?;
    let plans = plan(&read_align(&args.align)?, args.allow_orphans);
    let total: usize = plans
        .iter()
        .map(|plan| plan.moves.len() + plan.clears.len() + plan.tags.len())
        .sum();
    write_jsonl(&args.plan, &plans)?;
    let rekordbox: Vec<RekordboxRow> = plans.iter().flat_map(rekordbox_rows).collect();
    write_jsonl(&args.rekordbox_plan, &rekordbox)?;
    let report = summarise(&plans);
    std::fs::write(&args.report, &report)?;
    println!("{report}");
    println!("plan: {} release(s), {total} operation(s)", plans.len());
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

fn read_align(path: &Path) -> Result<Vec<AlignRow>, BoxError> {
    let body = std::fs::read_to_string(path)?;
    let mut rows = Vec::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        rows.push(serde_json::from_str(line)?);
    }
    Ok(rows)
}

fn plan(align: &[AlignRow], allow_orphans: bool) -> Vec<ReleasePlan> {
    let mut out = Vec::new();
    for release in align {
        // The file a track's name names, when that is not the file it is filed under.
        let mut target_of_file: BTreeMap<String, (String, String)> = BTreeMap::new();
        for line in &release.lines {
            if let Some(assigned) = &line.assigned_path
                && assigned != &line.current_path
            {
                target_of_file.insert(
                    assigned.clone(),
                    (line.position.clone(), line.title.clone()),
                );
            }
        }
        if target_of_file.is_empty() {
            continue;
        }
        let target_for_track: BTreeMap<&str, &str> = target_of_file
            .iter()
            .map(|(file, (position, _))| (position.as_str(), file.as_str()))
            .collect();
        let owner_of_file: BTreeMap<&str, &AlignLine> = release
            .lines
            .iter()
            .filter(|line| !line.current_path.is_empty())
            .map(|line| (line.current_path.as_str(), line))
            .collect();
        let mut claimed: BTreeSet<PathBuf> = BTreeSet::new();
        let mut final_names: BTreeMap<String, String> = BTreeMap::new();
        let mut plan = ReleasePlan {
            release: release.release,
            discogs: release.discogs,
            artist: release.artist.clone(),
            album: release.album.clone(),
            moves: Vec::new(),
            clears: Vec::new(),
            tags: Vec::new(),
            skips: Vec::new(),
        };
        for (file, (_, title)) in &target_of_file {
            let current = PathBuf::from(file);
            let Some(folder) = current.parent() else {
                plan.skips.push(format!("{file}: no parent folder"));
                continue;
            };
            let desired = library_track_file_name(title, file);
            let target = unique_file_name(folder, &desired, |candidate| {
                claimed.contains(candidate) || (candidate.exists() && candidate != current)
            });
            claimed.insert(target.clone());
            final_names.insert(file.clone(), target.to_string_lossy().into_owned());
        }
        for line in &release.lines {
            if let Some(file) = target_for_track.get(line.position.as_str()) {
                let Some(to) = final_names.get(*file) else {
                    continue;
                };
                plan.moves.push(Move {
                    position: line.position.clone(),
                    title: line.title.clone(),
                    file: (*file).to_owned(),
                    from: line.current_path.clone(),
                    to: to.clone(),
                });
                plan.tags.push(TagWrite {
                    position: line.position.clone(),
                    path: to.clone(),
                    title: line.title.clone(),
                });
            } else if !line.current_path.is_empty()
                && target_of_file.contains_key(&line.current_path)
            {
                plan.clears.push(line.position.clone());
            }
        }
        // A move whose target currently holds a file nobody else claims would overwrite that path in the store and
        // leave the old file unreferenced. Skip the whole release and report it; a person decides what that file is.
        let assigned: BTreeSet<&str> = target_of_file.keys().map(String::as_str).collect();
        let orphans: Vec<String> = plan
            .moves
            .iter()
            .filter(|mov| {
                !mov.from.is_empty()
                    && mov.from != mov.file
                    && !assigned.contains(mov.from.as_str())
            })
            .map(|mov| mov.from.clone())
            .collect();
        if !orphans.is_empty() {
            if allow_orphans {
                // The move is right and the displaced file belongs to no other title: unfile it and keep going.
                for orphan in &orphans {
                    if let Some(owner) = owner_of_file.get(orphan.as_str()) {
                        plan.clears.push(owner.position.clone());
                    }
                }
            } else {
                for orphan in orphans {
                    plan.skips.push(format!("would orphan {orphan}"));
                }
                plan.moves.clear();
                plan.clears.clear();
                plan.tags.clear();
            }
        }
        if !plan.moves.is_empty() || !plan.clears.is_empty() || !plan.skips.is_empty() {
            out.push(plan);
        }
    }
    out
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

fn summarise(plans: &[ReleasePlan]) -> String {
    let moves = plans.iter().map(|plan| plan.moves.len()).sum::<usize>();
    let clears = plans.iter().map(|plan| plan.clears.len()).sum::<usize>();
    let tags = plans.iter().map(|plan| plan.tags.len()).sum::<usize>();
    let skips = plans.iter().map(|plan| plan.skips.len()).sum::<usize>();
    let mut out = String::new();
    let _ = writeln!(out, "# Partial-folder reconciliation\n");
    let _ = writeln!(
        out,
        "{} release(s) considered: {moves} file move(s), {clears} track(s) cleared, {tags} tag write(s), {skips} skipped.\n",
        plans.len()
    );
    for plan in plans.iter().take(15) {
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
        }
        for clear in &plan.clears {
            let _ = writeln!(out, "- {clear}: cleared (its file moves to another track)");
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
        return Err("the app is running; close it before reconciling the store".into());
    }
    Ok(())
}

fn apply(args: &Args, plans: &[ReleasePlan]) -> Result<(), BoxError> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let backup = PathBuf::from(format!("{}.bak-reconcile-{stamp}", args.store.display()));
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
        // File ids from the store, before any row moves: the track that currently holds each file.
        let mut file_ids: BTreeMap<&str, i64> = BTreeMap::new();
        let mut missing_id = false;
        for mov in &plan.moves {
            let id: Option<i64> = conn
                .query_row(
                    "SELECT filed_file_id FROM tracks WHERE release_id = ?1 AND filed_path = ?2",
                    rusqlite::params![plan.release, mov.file],
                    |row| row.get(0),
                )
                .ok()
                .flatten();
            if let Some(id) = id {
                file_ids.insert(mov.file.as_str(), id);
            } else {
                failures.push(format!(
                    "{}: no filed_file_id for {}",
                    mov.position, mov.file
                ));
                missing_id = true;
            }
        }
        if missing_id {
            continue;
        }
        // Renames first, then the rows.
        for mov in &plan.moves {
            if mov.file == mov.to {
                continue;
            }
            if !Path::new(&mov.file).exists() && Path::new(&mov.to).exists() {
                continue;
            }
            if let Err(error) = std::fs::rename(&mov.file, &mov.to) {
                failures.push(format!("rename {} → {}: {error}", mov.file, mov.to));
            }
        }
        for mov in &plan.moves {
            let Some(file_id) = file_ids.get(mov.file.as_str()) else {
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
                "reconcile-path",
                plan.release,
                &mov.position,
                Some(&mov.title),
                Some(&mov.file),
                Some(&mov.to),
            )?;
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
                "reconcile-clear",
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
                "reconcile-tag",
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
             VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, 'partial-folder reconciliation')"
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
    align: PathBuf,
    plan: PathBuf,
    rekordbox_plan: PathBuf,
    report: PathBuf,
    allow_orphans: bool,
    execute: bool,
    confirm: bool,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut align = None;
        let mut plan = PathBuf::from("/tmp/reconcile-plan.jsonl");
        let mut rekordbox_plan = PathBuf::from("/tmp/reconcile-rekordbox.jsonl");
        let mut report = PathBuf::from("/tmp/reconcile-report.md");
        let mut allow_orphans = false;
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
                "--align" => {
                    index += 1;
                    align = Some(PathBuf::from(value(index)?));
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
                "--allow-orphans" => allow_orphans = true,
                "--execute" => execute = true,
                "--confirm" => confirm = true,
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required")?,
            align: align.ok_or("--align is required")?,
            plan,
            rekordbox_plan,
            report,
            allow_orphans,
            execute,
            confirm,
        })
    }
}
