//! The library repair: align every track with the file its name carries, then make the store, the file name, the
//! tags and Rekordbox agree.
//!
//! It consumes `library_align`'s per-release alignment (which file really holds which title) and `library_audit`'s
//! tag evidence, and produces a plan of four operations:
//!
//! - **reorder** — the release's files are all named by their titles but assigned to the wrong positions (Scan 7:
//!   file 03 is Discogs B2). The track's `filed_path` is pointed at the file its title names. A rename would freeze
//!   the error; only the paths change.
//! - **rename** — the pairing is right but the file name is not the title (`01. Artist - Title.flac`). The file is
//!   renamed to `Title.ext` (the library convention), with the app's ` (2)` suffix on a clash.
//! - **fix title** — the tag and the file name agree and the store is the odd one out (Golden Donna's second pass
//!   swapped two titles). `tracks.title` is set to the tag title.
//! - **write tag** — a file with no title tag, or one whose tag contradicts the store and the name.
//!
//! Recorder of truth: the legacy tagging policy was fill-empty, so a `TITLE` tag was never overwritten by the app;
//! where the tag agrees with the file name it is the recording's own evidence. File names decide the alignment;
//! the audit's tags decide a title-only conflict.
//!
//! Dry run by default. `--execute --confirm` backs the store up, then applies titles, renames, path assignments and
//! tags, one audited row at a time in `library_repairs`. The Rekordbox plan is written for
//! `scripts/apply-rekordbox-repairs.sh`.
//!
//! Usage from `rebuild/`:
//! `cargo run -q -p dss-core --example library_repair -- --store <db> --align <align.jsonl> --audit <audit.jsonl> \
//!  --plan <plan.jsonl> --rekordbox-plan <rb.jsonl> --report <report.md> [--execute --confirm] [--limit N]`

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "an operator repair reports progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "an operator repair renames the files it was pointed at, backs the store up, and opens the store it was given"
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
    class: String,
    lines: Vec<AlignLine>,
}

#[derive(Debug, Deserialize)]
struct AlignLine {
    position: String,
    title: String,
    current_path: String,
    assigned_path: Option<String>,
    /// The file's name carries this track's title (the alignment found it).
    #[serde(default)]
    named: bool,
}

#[derive(Debug, Deserialize)]
struct AuditRow {
    release: i64,
    position: String,
    stored: String,
    tag: Option<String>,
    path: String,
    class: String,
}

#[derive(Debug, Serialize)]
struct ReleasePlan {
    release: i64,
    discogs: Option<i64>,
    artist: String,
    album: String,
    class: String,
    title_fixes: Vec<Op>,
    moves: Vec<Op>,
    tags: Vec<Op>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum Op {
    FixTitle {
        release: i64,
        position: String,
        path: String,
        from: String,
        to: String,
    },
    Rename {
        release: i64,
        position: String,
        from: String,
        to: String,
        title: String,
    },
    SetPath {
        release: i64,
        position: String,
        from: String,
        to: String,
        title: String,
    },
    WriteTag {
        release: i64,
        position: String,
        path: String,
        title: String,
    },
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
    let align = read_jsonl::<AlignRow>(&args.align)?;
    let audit = read_jsonl::<AuditRow>(&args.audit)?;
    let plans = plan(&align, &audit, args.limit);
    write_jsonl(&args.plan, &plans)?;
    let rekordbox: Vec<RekordboxRow> = plans.iter().flat_map(rekordbox_rows).collect();
    write_jsonl(&args.rekordbox_plan, &rekordbox)?;
    let report = summarise(&plans);
    std::fs::write(&args.report, &report)?;
    println!("{report}");
    println!(
        "plan: {} release(s), {} operation(s) → {} and {}",
        plans.len(),
        count_ops(&plans),
        args.plan.display(),
        args.rekordbox_plan.display()
    );
    if !args.execute {
        return Ok(());
    }
    require_confirmation(&args)?;
    apply(&args, &plans)?;
    Ok(())
}

fn read_jsonl<T: for<'de> Deserialize<'de>>(path: &Path) -> Result<Vec<T>, BoxError> {
    let body = std::fs::read_to_string(path)?;
    let mut rows = Vec::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        rows.push(serde_json::from_str(line)?);
    }
    Ok(rows)
}

struct Assignment {
    position: String,
    title: String,
    current: String,
    file: String,
    named: bool,
    skip: bool,
}

fn plan(align: &[AlignRow], audit: &[AuditRow], limit: Option<usize>) -> Vec<ReleasePlan> {
    // Title fixes and tag writes from the tag audit, keyed by position.
    let mut title_fixes: BTreeMap<(i64, String), (String, String, String)> = BTreeMap::new();
    let mut tag_writes: BTreeMap<(i64, String), String> = BTreeMap::new();
    for row in audit {
        match row.class.as_str() {
            "title_wrong" => {
                if let Some(to) = &row.tag {
                    title_fixes.insert(
                        (row.release, row.position.clone()),
                        (row.stored.clone(), to.clone(), row.path.clone()),
                    );
                }
            }
            "tag_wrong" | "no_title_tag" => {
                tag_writes.insert((row.release, row.position.clone()), row.stored.clone());
            }
            _ => {}
        }
    }

    // Files the audit could not read, or that are gone, take part in no move: a path update to a missing file
    // would be worse than leaving it for the report.
    let unusable: BTreeSet<String> = audit
        .iter()
        .filter(|row| row.class == "missing_file" || row.class == "unreadable")
        .map(|row| row.path.clone())
        .collect();
    let mut plans = Vec::new();
    for release in align.iter().take(limit.unwrap_or(usize::MAX)) {
        let mut plan = ReleasePlan {
            release: release.release,
            discogs: release.discogs,
            artist: release.artist.clone(),
            album: release.album.clone(),
            class: release.class.clone(),
            title_fixes: Vec::new(),
            moves: Vec::new(),
            tags: Vec::new(),
        };
        // Current and target path per track. The target file is the one the name alignment assigned, or the track's
        // own file when the pairing is already right.
        // A permutation already resolves a crossed title/tag: the file the title names is the one the track will
        // point at, so a tag-driven title fix here would correct the same thing twice and flip the positions.
        let permutation = release.class == "permutation";
        let mut assignments = Vec::new();
        let mut permutation_skipped = false;
        for line in &release.lines {
            let key = (release.release, line.position.clone());
            let title = if permutation {
                line.title.clone()
            } else {
                title_fixes
                    .get(&key)
                    .map_or_else(|| line.title.clone(), |(_, to, _)| to.clone())
            };
            let file = if release.class == "permutation" {
                line.assigned_path
                    .clone()
                    .unwrap_or_else(|| line.current_path.clone())
            } else {
                line.current_path.clone()
            };
            let skip = unusable.contains(&file) || unusable.contains(&line.current_path);
            if permutation && skip {
                permutation_skipped = true;
            }
            assignments.push(Assignment {
                position: line.position.clone(),
                title,
                current: line.current_path.clone(),
                file,
                named: line.named && !skip,
                skip,
            });
        }
        for (key, (from, to, path)) in &title_fixes {
            if key.0 != release.release || permutation {
                continue;
            }
            plan.title_fixes.push(Op::FixTitle {
                release: release.release,
                position: key.1.clone(),
                path: path.clone(),
                from: from.clone(),
                to: to.clone(),
            });
        }
        if permutation_skipped {
            "permutation-skipped".clone_into(&mut plan.class);
            plans.push(plan);
            continue;
        }
        // The final name of each file the release keeps.
        let mut current_files: BTreeSet<PathBuf> =
            assignments.iter().map(|a| PathBuf::from(&a.file)).collect();
        let mut claimed: BTreeSet<PathBuf> = BTreeSet::new();
        let mut final_names: BTreeMap<String, String> = BTreeMap::new();
        for assignment in &assignments {
            let current = PathBuf::from(&assignment.file);
            let Some(folder) = current.parent() else {
                continue;
            };
            // Only a file whose name the alignment matched is renamed on trust; an unmatched name in a partial or
            // unaligned release is left for the report.
            let rename = release.class == "permutation" || assignment.named;
            let desired = if rename {
                library_track_file_name(&assignment.title, &assignment.file)
            } else {
                name(&assignment.file)
            };
            let desired_path = folder.join(&desired);
            let target = if desired_path == current {
                desired_path
            } else {
                // A name already claimed by another track in this release, or by a file that is not moving.
                unique_file_name(folder, &desired, |candidate| {
                    claimed.contains(candidate)
                        || (candidate.exists() && !current_files.contains(candidate))
                })
            };
            current_files.remove(&current);
            claimed.insert(target.clone());
            final_names.insert(
                assignment.file.clone(),
                target.to_string_lossy().into_owned(),
            );
        }
        // One rename per file, and one path update per track (a swap changes the track without moving its file).
        for assignment in &assignments {
            if assignment.skip {
                continue;
            }
            let Some(to) = final_names.get(&assignment.file) else {
                continue;
            };
            if to != &assignment.file {
                plan.moves.push(Op::Rename {
                    release: release.release,
                    position: assignment.position.clone(),
                    from: assignment.file.clone(),
                    to: to.clone(),
                    title: assignment.title.clone(),
                });
            }
            if &assignment.current != to {
                plan.moves.push(Op::SetPath {
                    release: release.release,
                    position: assignment.position.clone(),
                    from: assignment.current.clone(),
                    to: to.clone(),
                    title: assignment.title.clone(),
                });
            }
            // A rename does not change what the file says; only a permutation changes the track number/title the
            // file must carry, and the tag audit names the files whose tag is missing or wrong.
            let needs_tag = permutation
                || tag_writes.contains_key(&(release.release, assignment.position.clone()));
            if needs_tag {
                plan.tags.push(Op::WriteTag {
                    release: release.release,
                    position: assignment.position.clone(),
                    path: to.clone(),
                    title: assignment.title.clone(),
                });
            }
        }
        plans.push(plan);
    }
    plans
}

fn count_ops(plans: &[ReleasePlan]) -> usize {
    plans
        .iter()
        .map(|plan| plan.title_fixes.len() + plan.moves.len() + plan.tags.len())
        .sum()
}

fn rekordbox_rows(plan: &ReleasePlan) -> Vec<RekordboxRow> {
    let mut rows = Vec::new();
    for op in &plan.moves {
        if let Op::Rename {
            from, to, title, ..
        } = op
        {
            // A path assignment without a rename does not change a file's name in Rekordbox; the recording's title
            // is already the one the tag audit found, so there is nothing to update there either.
            rows.push(RekordboxRow {
                folder: parent(from),
                old_name: name(from),
                new_name: name(to),
                title: title.clone(),
            });
        }
    }
    for op in &plan.title_fixes {
        if let Op::FixTitle { path, to, .. } = op {
            rows.push(RekordboxRow {
                folder: parent(path),
                old_name: name(path),
                new_name: name(path),
                title: to.clone(),
            });
        }
    }
    rows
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
    let mut out = String::new();
    let renames = plans
        .iter()
        .flat_map(|plan| &plan.moves)
        .filter(|op| matches!(op, Op::Rename { .. }))
        .count();
    let set_paths = plans
        .iter()
        .flat_map(|plan| &plan.moves)
        .filter(|op| matches!(op, Op::SetPath { .. }))
        .count();
    let titles = plans
        .iter()
        .map(|plan| plan.title_fixes.len())
        .sum::<usize>();
    let tags = plans.iter().map(|plan| plan.tags.len()).sum::<usize>();
    let permutations = plans
        .iter()
        .filter(|plan| plan.class == "permutation")
        .count();
    let _ = writeln!(out, "# Library repair plan\n");
    let _ = writeln!(
        out,
        "- releases: {}\n- permutations (path reassignments): {permutations}\n- file renames: {renames}\n- \
         store path updates: {set_paths}\n- title fixes: {titles}\n- tag writes: {tags}",
        plans.len()
    );
    let _ = writeln!(out, "\n## Permutations\n");
    for plan in plans.iter().filter(|plan| plan.class == "permutation") {
        let _ = writeln!(
            out,
            "### {} — {} — {}\n",
            plan.discogs
                .map_or_else(|| plan.release.to_string(), |id| id.to_string()),
            plan.artist,
            plan.album
        );
        for op in &plan.moves {
            if let Op::SetPath {
                position, from, to, ..
            } = op
            {
                let _ = writeln!(out, "- {position}: {} → {}", name(from), name(to));
            }
        }
    }
    let _ = writeln!(out, "\n## First renames\n");
    for op in plans.iter().flat_map(|plan| &plan.moves).take(25) {
        if let Op::Rename { from, to, .. } = op {
            let _ = writeln!(out, "- `{from}` → `{}`", name(to));
        }
    }
    out
}

fn require_confirmation(args: &Args) -> Result<(), BoxError> {
    if !args.confirm {
        return Err("refusing to write: pass --execute --confirm".into());
    }
    let running = std::process::Command::new("pgrep")
        .args(["-x", "darksoulseek"])
        .output()
        .is_ok_and(|output| !output.stdout.is_empty());
    if running {
        return Err("the app is running; close it before repairing the store".into());
    }
    Ok(())
}

fn apply(args: &Args, plans: &[ReleasePlan]) -> Result<(), BoxError> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let backup = PathBuf::from(format!(
        "{}.bak-library-repair-{stamp}",
        args.store.display()
    ));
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
    let now = i64::try_from(stamp)?;
    let writer = FileTagWriter;
    let mut done = 0;
    let mut failures = Vec::new();
    let total = count_ops(plans);

    for plan in plans {
        // 1. Titles (nothing moves).
        for op in &plan.title_fixes {
            match apply_title(op, &conn, now) {
                Ok(()) => done += 1,
                Err(error) => failures.push(error),
            }
        }
        // 2. File names, two-phase so a swap of names cannot collide. The path updates come after, against the
        //    final names. A release whose file move failed keeps its old paths: pointing the store at a name that
        //    was never written would be worse than a reported failure.
        let renames: Vec<&Op> = plan
            .moves
            .iter()
            .filter(|op| matches!(op, Op::Rename { .. }))
            .collect();
        let mut release_failed = false;
        let mut renamed = 0_usize;
        for op in &renames {
            match rename_two_phase(op) {
                Ok(()) => {
                    renamed += 1;
                    done += 1;
                    if renamed.is_multiple_of(100) {
                        eprintln!(
                            "renamed {renamed}/{} in {}",
                            renames.len(),
                            plan.discogs
                                .map_or_else(|| plan.release.to_string(), |id| id.to_string())
                        );
                    }
                }
                Err(error) => {
                    release_failed = true;
                    failures.push(error);
                }
            }
        }
        if release_failed {
            continue;
        }
        // 3. Store paths: for a permutation the track changes file without the file moving; for a rename the path
        //    follows the new name.
        for op in &plan.moves {
            if let Op::SetPath {
                release,
                position,
                from,
                to,
                title,
            } = op
            {
                let source = if renames
                    .iter()
                    .any(|rename| matches!(rename, Op::Rename { from: old, .. } if old == from))
                {
                    to.clone()
                } else {
                    from.clone()
                };
                let current: Option<String> = conn
                    .query_row(
                        "SELECT filed_path FROM tracks WHERE release_id = ?1 AND position = ?2",
                        rusqlite::params![release, position],
                        |row| row.get(0),
                    )
                    .ok();
                if current.as_deref() == Some(to.as_str()) {
                    continue;
                }
                let changed = conn
                    .execute(
                        "UPDATE tracks SET filed_path = ?1 WHERE release_id = ?2 AND position = ?3 \
                         AND filed_path = ?4",
                        rusqlite::params![to, release, position, from],
                    )
                    .unwrap_or(0);
                if changed == 1 {
                    audit(
                        &conn,
                        now,
                        "path",
                        *release,
                        position,
                        None,
                        Some(title),
                        Some(from),
                        Some(to),
                        "track points at the file its title names",
                    )?;
                    done += 1;
                } else {
                    failures.push(format!(
                        "path {release}/{position}: {changed} row(s) changed ({source} → {to})"
                    ));
                }
            }
        }
        // 4. Tags, at the final path.
        for op in &plan.tags {
            match apply_tag(&writer, op, &conn, now) {
                Ok(()) => done += 1,
                Err(error) => failures.push(error),
            }
        }
        if done % 100 == 0 && done > 0 {
            eprintln!("{done}/{total}");
        }
    }
    println!("{done}/{total} operation(s) applied");
    for failure in &failures {
        eprintln!("failed: {failure}");
    }
    if !failures.is_empty() {
        std::fs::write(
            args.report.with_extension("failures.txt"),
            failures.join("\n") + "\n",
        )?;
        return Err(format!("{} operation(s) failed; see the report", failures.len()).into());
    }
    Ok(())
}

fn apply_title(op: &Op, conn: &Connection, now: i64) -> Result<(), String> {
    let Op::FixTitle {
        release,
        position,
        path,
        from,
        to,
    } = op
    else {
        return Ok(());
    };
    let current: Option<String> = conn
        .query_row(
            "SELECT title FROM tracks WHERE release_id = ?1 AND position = ?2",
            rusqlite::params![release, position],
            |row| row.get(0),
        )
        .ok();
    if current.as_deref() == Some(to.as_str()) {
        return Ok(());
    }
    let changed = conn
        .execute(
            "UPDATE tracks SET title = ?1 WHERE release_id = ?2 AND position = ?3 AND title = ?4",
            rusqlite::params![to, release, position, from],
        )
        .map_err(|error| format!("title {path}: {error}"))?;
    if changed != 1 {
        return Err(format!("title {path}: {changed} row(s) changed"));
    }
    audit(
        conn,
        now,
        "title",
        *release,
        position,
        Some(from),
        Some(to),
        Some(path),
        Some(path),
        "store title corrected to the file's own tag",
    )?;
    Ok(())
}

fn rename_two_phase(op: &Op) -> Result<(), String> {
    let Op::Rename { from, to, .. } = op else {
        return Ok(());
    };
    let from_path = Path::new(from);
    if !from_path.exists() && Path::new(to).exists() {
        // A previous run already moved it.
        return Ok(());
    }
    if !from_path.exists() {
        return Err(format!("rename {from}: missing"));
    }
    if !Path::new(to).exists() {
        return std::fs::rename(from_path, to)
            .map_err(|error| format!("rename {from} → {to}: {error}"));
    }
    // The target is another file's current name: park this one under a temporary name first, so a swap of names
    // cannot collide.
    let folder = Path::new(to).parent().ok_or("no parent folder")?;
    let extension = Path::new(to)
        .extension()
        .and_then(|ext| ext.to_str())
        .unwrap_or("tmp");
    let temp = folder.join(format!(".dss-repair-{}.{extension}", std::process::id()));
    std::fs::rename(from_path, &temp).map_err(|error| format!("rename {from} → temp: {error}"))?;
    std::fs::rename(&temp, to).map_err(|error| {
        drop(std::fs::rename(&temp, from_path));
        format!("rename {from} → {to}: {error}")
    })?;
    Ok(())
}

fn apply_tag(writer: &dyn TagWriter, op: &Op, conn: &Connection, now: i64) -> Result<(), String> {
    let Op::WriteTag {
        release,
        position,
        path,
        title,
    } = op
    else {
        return Ok(());
    };
    let patch = TagPatch {
        title: Some(title.clone()),
        track_number: Some(position.clone()),
        ..TagPatch::default()
    };
    writer
        .apply(Path::new(path), &patch)
        .map_err(|error| format!("tag {path}: {error}"))?;
    audit(
        conn,
        now,
        "tag",
        *release,
        position,
        None,
        Some(title),
        Some(path),
        Some(path),
        "title and track number written from the aligned track",
    )?;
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
    old_title: Option<&str>,
    new_title: Option<&str>,
    old_path: Option<&str>,
    new_path: Option<&str>,
    note: &str,
) -> Result<(), String> {
    conn.execute(
        &format!(
            "INSERT INTO {REPAIR} (at, kind, release_id, position, old_title, new_title, old_path, new_path, note)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)"
        ),
        rusqlite::params![now, kind, release, position, old_title, new_title, old_path, new_path, note],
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
    audit: PathBuf,
    plan: PathBuf,
    rekordbox_plan: PathBuf,
    report: PathBuf,
    limit: Option<usize>,
    execute: bool,
    confirm: bool,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut align = None;
        let mut audit = None;
        let mut plan = PathBuf::from("/tmp/library-repair-plan.jsonl");
        let mut rekordbox_plan = PathBuf::from("/tmp/library-repair-rekordbox.jsonl");
        let mut report = PathBuf::from("/tmp/library-repair-report.md");
        let mut limit = None;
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
                "--audit" => {
                    index += 1;
                    audit = Some(PathBuf::from(value(index)?));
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
                "--limit" => {
                    index += 1;
                    limit = Some(value(index)?.parse()?);
                }
                "--execute" => execute = true,
                "--confirm" => confirm = true,
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required")?,
            align: align.ok_or("--align is required")?,
            audit: audit.ok_or("--audit is required")?,
            plan,
            rekordbox_plan,
            report,
            limit,
            execute,
            confirm,
        })
    }
}
