//! The title repair: for every release, pair the folder's file NAMES with the Discogs tracklist (never the
//! positions), try the release's own pressing first, then the other pressings of its master, and propose the title
//! Discogs gives each file. Writes a markdown report; `--apply` writes the titles and an audit row for each one.
//!
//! The strategy is the legacy `src/discogs/tracklist-repair.ts` one, adapted to this library. A pressing that does
//! not name the files is refused and the release is reported — a wrong title is worse than a number.
//!
//! Every applied change is recorded in `title_repairs`, a one-off audit table in the same store: what the title was,
//! what it became, the file the track was filed under, and the Discogs pressing the title came from. That is the
//! trace the rename pass needs later: the files will keep their names for now, and when they are renamed the
//! `old_path` rows say which file a Rekordbox path used to point at.
//!
//! Usage:
//! `DISCOGS_TOKEN=… cargo run -p dss-core --example title_repair -- <db> [--all] [--limit N] [--out FILE] [--apply]
//! [--versions] [--complete-only]`
//!
//! Without `--all`, only releases holding a title shaped like a file name are examined; with it, every filed
//! release is. The store is opened read-only unless `--apply`, which backs it up first.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use dss_core::clock::SystemClock;
use dss_core::collection::{Discogs, DiscogsError, DiscogsToken, HttpDiscogs};
use dss_core::library::track_title::{
    align_titles_either_way, file_key, file_key_of_title, fold_text, match_titles_by_name,
    title_looks_like_a_filename,
};
use dss_core::store::open_read_only;
use rusqlite::Connection;

mod consolidate;
mod jev;
mod plan;
use plan::{
    TrackLine, apply_plan, enrich_durations, is_cleanup, plan_of, render, resolve_durations,
};

/// How many other pressings one release may ask about. The cap bounds a master with dozens of editions; the legacy
/// fetched the whole first page, which is what made it slow.
const MAX_VERSIONS: usize = 6;

/// One filed track as the store knows it.
struct Track {
    position: String,
    title: String,
    duration_ms: Option<i64>,
    /// The full path the track is filed under, kept verbatim for the audit.
    path: String,
    /// The file's name only: the folder says nothing about which track it holds.
    file: String,
}

struct Release {
    /// The store's own id: `tracks.release_id` points at this, not at the Discogs one.
    id: i64,
    discogs: i64,
    artist: String,
    album: String,
    folder: Option<String>,
    tracks: Vec<Track>,
    /// How many tracks the release has in all, filed or not: a folder shorter than this is incomplete, and the
    /// report says so next to the titles it proposes.
    total: usize,
}

#[expect(
    clippy::print_stdout,
    reason = "this example exists to show its progress while it asks Discogs"
)]
fn say(line: &str) {
    println!("{line}");
}

#[expect(
    clippy::struct_excessive_bools,
    reason = "each field is one command-line switch; an options enum would only rename the same four"
)]
struct Options {
    db: PathBuf,
    limit: Option<usize>,
    out: PathBuf,
    all: bool,
    apply: bool,
    complete_only: bool,
    versions: bool,
    /// Write the structured plan the agent reviews and can edit, instead of only the markdown report.
    plan: Option<PathBuf>,
    /// Apply a reviewed plan file: no Discogs call, only the store.
    apply_plan: Option<PathBuf>,
    /// Fill a plan's file durations by reading the files, without asking Discogs again.
    enrich_durations: Option<PathBuf>,
    /// Re-propose the titles of the uncertain releases by matching file durations to Discogs durations.
    resolve_durations: Option<PathBuf>,
    /// Re-propose the uncertain releases with Jev (`TypeSafe`), from the plan's file durations and the Discogs
    /// tracklist.
    jev: Option<PathBuf>,
    /// The confidence below which a Jev pick is not written into the plan.
    jev_min_confidence: f64,
    /// How many releases `--jev` asks about; for a first, cheap look.
    jev_limit: Option<usize>,
    /// Read each file's real duration before asking Jev, so duration becomes evidence.
    jev_durations: bool,
    /// Ask Jev again about releases it already answered.
    jev_redo: bool,
    /// Ask Jev only about releases whose stored titles still look like file names.
    jev_polluted_only: bool,
    /// Examine only the releases holding a title that still looks like a file name (or carries a ` - `).
    only_suspects: bool,
    /// Write the retag/rename plan for the repaired files to this path (dry run unless `--execute`).
    consolidate: Option<PathBuf>,
    /// Actually write the tags and rename the files of a consolidation plan.
    execute: bool,
    /// Limit the consolidation to the first N files.
    consolidate_limit: Option<usize>,
    /// Rename and audit without rewriting tags (the tag pass can follow on its own).
    rename_only: bool,
    /// Rewrite the tags of the already-renamed files, without touching their paths.
    tags_only: bool,
}

#[expect(
    clippy::disallowed_methods,
    reason = "a one-off operator tool takes its token and its store path from the shell"
)]
fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = Options::parse()?;
    if let Some(path) = options.consolidate.clone() {
        let done = consolidate::run(
            &options.db,
            &path,
            options.execute,
            options.consolidate_limit,
            !options.rename_only,
            options.tags_only,
        )?;
        say(&format!(
            "{done} fichier(s) consolidés, plan dans {}",
            path.display()
        ));
        return Ok(());
    }
    if let Some(path) = options.jev.clone() {
        let token = DiscogsToken::new(
            std::env::var("DISCOGS_TOKEN").map_err(|_| "DISCOGS_TOKEN is not set")?,
        );
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let jev_options = jev::Options {
            min_confidence: options.jev_min_confidence,
            limit: options.jev_limit,
            durations: options.jev_durations,
            redo: options.jev_redo,
            polluted_only: options.jev_polluted_only,
        };
        let resolved = runtime.block_on(jev::resolve(
            &token,
            &options.db,
            &path,
            &jev::model(),
            &jev_options,
        ))?;
        say(&format!(
            "{resolved} titles re-proposed by Jev in {}",
            path.display()
        ));
        return Ok(());
    }
    if let Some(path) = options.enrich_durations.clone() {
        let filled = enrich_durations(&path)?;
        say(&format!(
            "{filled} file durations read into {}",
            path.display()
        ));
        return Ok(());
    }
    if let Some(path) = options.resolve_durations.clone() {
        let token = DiscogsToken::new(
            std::env::var("DISCOGS_TOKEN").map_err(|_| "DISCOGS_TOKEN is not set")?,
        );
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let resolved = runtime.block_on(resolve_durations(&token, &path))?;
        say(&format!(
            "{resolved} titles re-proposed by duration in {}",
            path.display()
        ));
        return Ok(());
    }
    if let Some(plan) = options.apply_plan.clone() {
        let applied = apply_plan(&options.db, &plan)?;
        say(&format!("{applied} titles applied from {}", plan.display()));
        return Ok(());
    }
    let token =
        DiscogsToken::new(std::env::var("DISCOGS_TOKEN").map_err(|_| "DISCOGS_TOKEN is not set")?);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    runtime.block_on(run(options, token))
}

impl Options {
    fn parse() -> Result<Self, Box<dyn std::error::Error>> {
        let mut args = std::env::args().skip(1);
        let db = args
            .next()
            .ok_or("usage: title_repair <db> [--all] [--limit N] [--out FILE] [--apply]")?;
        let mut options = Self {
            db: PathBuf::from(db),
            limit: None,
            out: PathBuf::from("title-repair-report.md"),
            all: false,
            apply: false,
            complete_only: false,
            versions: false,
            plan: None,
            apply_plan: None,
            enrich_durations: None,
            resolve_durations: None,
            jev: None,
            jev_min_confidence: jev::default_min_confidence(),
            jev_limit: None,
            jev_durations: false,
            jev_redo: false,
            jev_polluted_only: false,
            only_suspects: false,
            consolidate: None,
            execute: false,
            consolidate_limit: None,
            rename_only: false,
            tags_only: false,
        };
        while let Some(arg) = args.next() {
            match arg.as_str() {
                "--all" => options.all = true,
                "--apply" => options.apply = true,
                "--complete-only" => options.complete_only = true,
                "--versions" => options.versions = true,
                "--plan" => {
                    options.plan = Some(PathBuf::from(args.next().ok_or("--plan needs a path")?));
                }
                "--apply-plan" => {
                    options.apply_plan = Some(PathBuf::from(
                        args.next().ok_or("--apply-plan needs a path")?,
                    ));
                }
                "--enrich-durations" => {
                    options.enrich_durations = Some(PathBuf::from(
                        args.next().ok_or("--enrich-durations needs a path")?,
                    ));
                }
                "--resolve-durations" => {
                    options.resolve_durations = Some(PathBuf::from(
                        args.next().ok_or("--resolve-durations needs a path")?,
                    ));
                }
                "--jev" => {
                    options.jev = Some(PathBuf::from(args.next().ok_or("--jev needs a path")?));
                }
                "--jev-min-confidence" => {
                    options.jev_min_confidence = args
                        .next()
                        .ok_or("--jev-min-confidence needs a number")?
                        .parse()?;
                }
                "--jev-limit" => {
                    options.jev_limit =
                        Some(args.next().ok_or("--jev-limit needs a number")?.parse()?);
                }
                "--jev-durations" => options.jev_durations = true,
                "--jev-redo" => options.jev_redo = true,
                "--jev-polluted-only" => options.jev_polluted_only = true,
                "--only-suspects" => options.only_suspects = true,
                "--consolidate" => {
                    options.consolidate = Some(PathBuf::from(
                        args.next().ok_or("--consolidate needs a path")?,
                    ));
                }
                "--execute" => options.execute = true,
                "--rename-only" => options.rename_only = true,
                "--tags-only" => options.tags_only = true,
                "--consolidate-limit" => {
                    options.consolidate_limit = Some(
                        args.next()
                            .ok_or("--consolidate-limit needs a number")?
                            .parse()?,
                    );
                }
                "--limit" => {
                    options.limit = Some(args.next().ok_or("--limit needs a number")?.parse()?);
                }
                "--out" => {
                    options.out = PathBuf::from(args.next().ok_or("--out needs a path")?);
                }
                other => return Err(format!("unknown argument {other:?}").into()),
            }
        }
        Ok(options)
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "the report is the tool's output; the store is the only input"
)]
async fn run(options: Options, token: DiscogsToken) -> Result<(), Box<dyn std::error::Error>> {
    let mut examined = releases(&options.db, options.all, options.only_suspects)?;
    if options.complete_only {
        examined.retain(|release| release.total == release.tracks.len());
    }
    let to_process: Vec<&Release> = match options.limit {
        Some(limit) => examined.iter().take(limit).collect(),
        None => examined.iter().collect(),
    };
    say(&format!(
        "{} releases to examine ({} filed tracks); asking Discogs for {}",
        examined.len(),
        examined
            .iter()
            .map(|release| release.tracks.len())
            .sum::<usize>(),
        to_process.len()
    ));

    let client = HttpDiscogs::production(Arc::new(SystemClock))?;
    let mut report = Report::default();
    for (index, release) in to_process.iter().enumerate() {
        say(&format!(
            "[{}/{}] release {} — {} — {}",
            index + 1,
            to_process.len(),
            release.discogs,
            release.artist,
            release.album
        ));
        match repair(&client, &token, release, options.versions).await {
            Ok(Found::Titles(outcome)) => report.repaired.push(outcome),
            Ok(Found::Refused(reason)) => report.refused.push(Refusal {
                id: release.id,
                discogs: release.discogs,
                artist: release.artist.clone(),
                album: release.album.clone(),
                reason,
            }),
            Err(error) => report.failed.push((release.discogs, error.to_string())),
        }
    }

    if let Some(path) = &options.plan {
        let plan = plan_of(&report, &options.db);
        std::fs::write(path, serde_json::to_string_pretty(&plan)?)?;
        say(&format!("plan: {}", path.display()));
    }
    if options.apply {
        let applied = apply(&options.db, &report, &options.out)?;
        say(&format!(
            "\n{applied} titles applied, with an audit row each."
        ));
    }
    let markdown = render(&options.db, &options.out, &report, &examined, options.apply);
    std::fs::write(&options.out, markdown)?;
    say(&format!(
        "\n{} releases with changes, {} refused, {} could not be asked — report in {}",
        report
            .repaired
            .iter()
            .filter(|outcome| !outcome.changes.is_empty())
            .count(),
        report.refused.len(),
        report.failed.len(),
        options.out.display()
    ));
    Ok(())
}

/// Every release with filed tracks, in release order. `all` decides whether a release without a title shaped like a
/// file name is examined too: a title the import already mangled once no longer has that shape, and only Discogs can
/// say whether it is right.
#[expect(
    clippy::disallowed_methods,
    reason = "the scan reads a snapshot of the store; the snapshot name carries the wall clock"
)]
fn releases(
    path: &Path,
    all: bool,
    coarse: bool,
) -> Result<Vec<Release>, Box<dyn std::error::Error>> {
    // A read-only open of the live store may need its `-shm`, which this process cannot create; a snapshot in the
    // temp directory is the same data and needs nothing from the app's directory.
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let snapshot = std::env::temp_dir().join(format!("dss-scan-{stamp}.db"));
    std::fs::copy(path, &snapshot)?;
    let conn: Connection = open_read_only(&snapshot)?;
    let mut statement = conn.prepare(
        "SELECT r.id, r.discogs_id, r.artist, r.title, t.position, t.title, t.filed_path, t.duration_ms,
                (SELECT COUNT(*) FROM tracks all_tracks WHERE all_tracks.release_id = r.id)
         FROM releases r JOIN tracks t ON t.release_id = r.id
         WHERE r.discogs_id IS NOT NULL AND t.outcome = 'filed' AND t.filed_path IS NOT NULL
         ORDER BY r.id, t.ordinal",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, Option<i64>>(7)?,
                row.get::<_, i64>(8)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    let mut releases: BTreeMap<i64, Release> = BTreeMap::new();
    for (id, discogs, artist, album, position, title, filed_path, duration_ms, total) in rows {
        let path = PathBuf::from(&filed_path);
        let file = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        let folder = path
            .parent()
            .map(|parent| parent.to_string_lossy().into_owned());
        releases
            .entry(id)
            .or_insert_with(|| Release {
                id,
                discogs,
                artist,
                album,
                folder,
                tracks: Vec::new(),
                total: usize::try_from(total).unwrap_or(usize::MAX),
            })
            .tracks
            .push(Track {
                position,
                title,
                duration_ms,
                path: filed_path,
                file,
            });
    }

    Ok(releases
        .into_values()
        .filter(|release| {
            all || release.tracks.iter().any(|track| {
                title_looks_like_a_filename(&track.title, &release.artist, &release.album)
                    || (coarse && track.title.contains(" - "))
            })
        })
        .collect())
}

enum Found {
    Titles(Outcome),
    Refused(String),
}

struct Outcome {
    id: i64,
    discogs: i64,
    artist: String,
    album: String,
    folder: Option<String>,
    /// The pressing the titles came from, for the reader to open on Discogs and check by eye.
    source: i64,
    /// `(position, current, proposed, file path)`, only for the tracks whose title actually changes.
    changes: Vec<(String, String, String, String)>,
    /// Tracks no title named, left exactly as they were.
    unpaired: usize,
    /// Filed tracks and the release's total, so the report can show an incomplete folder.
    filed: usize,
    total: usize,
    /// Every track, paired or not, exactly as the plan hands it to the reviewer.
    tracks: Vec<TrackLine>,
}

/// `with_versions` asks the master's other pressings when the release's own tracklist does not name the files. It is
/// off by default: a version entry has no tracklist, so each one costs a request, and on this library the stored
/// tracklists are the release's own — the other pressings rarely name a folder the own one could not.
async fn repair(
    client: &HttpDiscogs,
    token: &DiscogsToken,
    release: &Release,
    with_versions: bool,
) -> Result<Found, DiscogsError> {
    let files: Vec<String> = release
        .tracks
        .iter()
        .map(|track| file_key(&track.file))
        .collect();

    let own = fetch(client, token, release.discogs).await?;
    if let Some(aligned) = align(&own.tracks, &files) {
        return Ok(Found::Titles(outcome(
            release,
            own.discogs.0,
            &own.tracks,
            &aligned,
        )));
    }

    if with_versions && let Some(master) = own.master_id {
        let versions = client
            .master_version_ids(token, master, own.discogs)
            .await?;
        for id in versions.into_iter().take(MAX_VERSIONS) {
            let version = fetch(client, token, id.0).await?;
            if let Some(aligned) = align(&version.tracks, &files) {
                return Ok(Found::Titles(outcome(
                    release,
                    version.discogs.0,
                    &version.tracks,
                    &aligned,
                )));
            }
        }
    }
    Ok(Found::Refused(format!(
        "Discogs donne {} piste(s), le dossier en a {} ; aucun pressage ne nomme ces fichiers",
        own.tracks.len(),
        files.len()
    )))
}

/// The title indices aligned to `files`, or `None` when the pressing does not describe this folder.
///
/// A whole folder is aligned as a sequence, in both directions. A folder holding only some of the release's tracks
/// has no sequence to align, so each file is paired on its own, and only when exactly one title fits it.
fn align(tracks: &[domain::FetchedTrack], files: &[String]) -> Option<Vec<Option<usize>>> {
    let titles: Vec<String> = tracks
        .iter()
        .map(|track| file_key_of_title(&track.title))
        .collect();
    if tracks.len().abs_diff(files.len()) <= 1
        && let Some(aligned) = align_titles_either_way(&titles, files)
    {
        return Some(aligned);
    }
    let matched = match_titles_by_name(&titles, files);
    matched.iter().any(Option::is_some).then_some(matched)
}

fn outcome(
    release: &Release,
    source: i64,
    tracks: &[domain::FetchedTrack],
    aligned: &[Option<usize>],
) -> Outcome {
    let mut changes = Vec::new();
    let mut unpaired = 0;
    let mut lines = Vec::new();
    for (index, track) in release.tracks.iter().enumerate() {
        let proposed = aligned[index].and_then(|title| tracks.get(title));
        if proposed.is_none() {
            unpaired += 1;
        }
        lines.push(TrackLine {
            position: track.position.clone(),
            file: track.file.clone(),
            path: track.path.clone(),
            old_title: track.title.clone(),
            proposed: proposed.map(|title| title.title.clone()),
            discogs_position: proposed.map(|title| title.position.0.clone()),
            discogs_duration_ms: track.duration_ms,
            file_duration_ms: None,
            jev_confidence: None,
            apply: true,
        });
        if let Some(proposed) = proposed
            && fold_text(&proposed.title) != fold_text(&track.title)
        {
            changes.push((
                track.position.clone(),
                track.title.clone(),
                proposed.title.clone(),
                track.path.clone(),
            ));
        }
    }
    Outcome {
        id: release.id,
        discogs: release.discogs,
        artist: release.artist.clone(),
        album: release.album.clone(),
        folder: release.folder.clone(),
        source,
        changes,
        unpaired,
        filed: release.tracks.len(),
        total: release.total,
        tracks: lines,
    }
}

#[expect(
    clippy::disallowed_methods,
    reason = "a 429 tells this tool how long to wait; the app's job runner owns the same wait in production"
)]
async fn fetch(
    client: &HttpDiscogs,
    token: &DiscogsToken,
    id: i64,
) -> Result<domain::FetchedRelease, DiscogsError> {
    match client.release(token, domain::DiscogsId(id)).await {
        Err(DiscogsError::RateLimited(wait)) => {
            tokio::time::sleep(wait).await;
            client.release(token, domain::DiscogsId(id)).await
        }
        other => other,
    }
}

#[derive(Default)]
struct Report {
    repaired: Vec<Outcome>,
    refused: Vec<Refusal>,
    failed: Vec<(i64, String)>,
}

struct Refusal {
    id: i64,
    discogs: i64,
    artist: String,
    album: String,
    reason: String,
}

/// Writes every proposed title, and one audit row per title, in a single transaction. The store is copied first with
/// `VACUUM INTO`, which is consistent even while the app is running.
#[expect(
    clippy::disallowed_methods,
    reason = "the audit tool writes the store directly; it is not the app and does not go through store::open"
)]
fn apply(path: &Path, report: &Report, out: &Path) -> Result<usize, Box<dyn std::error::Error>> {
    let stamp = i64::try_from(SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs())?;
    let backup = PathBuf::from(format!("{}.bak-titles-{stamp}", path.display()));
    {
        let conn = Connection::open(path)?;
        conn.execute("VACUUM INTO ?1", [backup.to_string_lossy().into_owned()])?;
    }
    say(&format!("backup: {}", backup.display()));

    let mut conn = Connection::open(path)?;
    conn.busy_timeout(std::time::Duration::from_secs(10))?;
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS title_repairs (
            id                INTEGER PRIMARY KEY,
            applied_at        INTEGER NOT NULL,
            release_id        INTEGER NOT NULL,
            discogs_id        INTEGER,
            position          TEXT NOT NULL,
            old_title         TEXT NOT NULL,
            new_title         TEXT NOT NULL,
            old_path          TEXT,
            new_path          TEXT,
            source_release_id INTEGER,
            decided_by        TEXT,
            confidence        REAL,
            run               TEXT
        );
        CREATE INDEX IF NOT EXISTS title_repairs_by_old_path ON title_repairs (old_path);",
    )?;

    let run = out.to_string_lossy().into_owned();
    let transaction = conn.transaction()?;
    let mut applied = 0;
    for outcome in &report.repaired {
        // Only a folder whose files all paired with a title, in order, is written: a partial folder leaves a track
        // unnamed, and the next title would land on the wrong row. Those stay in the report for a human to decide.
        if outcome.total > outcome.filed || outcome.unpaired > 0 {
            continue;
        }
        for (position, old, new, old_path) in &outcome.changes {
            if !is_cleanup(old, new) {
                continue;
            }
            let updated = transaction.execute(
                "UPDATE tracks SET title = ?1 WHERE release_id = ?2 AND position = ?3 AND title = ?4",
                rusqlite::params![new, outcome.id, position, old],
            )?;
            if updated != 1 {
                return Err(format!(
                    "release {} position {position}: the title changed under the report, nothing applied",
                    outcome.id
                )
                .into());
            }
            transaction.execute(
                "INSERT INTO title_repairs
                    (applied_at, release_id, discogs_id, position, old_title, new_title, old_path,
                     new_path, source_release_id, decided_by, confidence, run)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, NULL, ?8, 'filename', NULL, ?9)",
                rusqlite::params![
                    stamp,
                    outcome.id,
                    outcome.discogs,
                    position,
                    old,
                    new,
                    old_path,
                    outcome.source,
                    run
                ],
            )?;
            applied += 1;
        }
    }
    transaction.commit()?;
    Ok(applied)
}
