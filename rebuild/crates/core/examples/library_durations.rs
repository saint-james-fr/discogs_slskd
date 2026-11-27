//! Fetch the Discogs durations a legacy import never stored, for the releases the repair could not align by name.
//!
//! The store's `tracks.duration_ms` is NULL for the old imports. Length is the independent evidence that settled
//! Scan 7 (file 03 = 337 s matched Discogs B2 = 335 s), and the remaining file↔title swaps need it. This tool reads
//! the audit report to pick the releases that still have a mismatch, asks Discogs for each release once, and fills
//! only the NULL durations — a stored value is never overwritten. Every write is audited in `library_repairs`.
//!
//! Usage from `rebuild/`:
//! `DISCOGS_TOKEN=… cargo run -q -p dss-core --example library_durations -- --store <db> --audit <audit.jsonl> \
//!  [--classes name_wrong,disagree] [--limit N] [--execute --confirm]`

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "an operator tool reports progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "an operator tool backs the store up, opens it, and waits between Discogs requests"
)]

use std::collections::BTreeSet;
use std::error::Error;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::Connection;
use serde::Deserialize;

type BoxError = Box<dyn Error>;

#[derive(Debug, Deserialize)]
struct AuditRow {
    release: i64,
    class: String,
}

#[derive(Debug, Deserialize)]
struct DiscogsRelease {
    #[serde(default)]
    tracklist: Vec<DiscogsTrack>,
}

#[derive(Debug, Deserialize)]
struct DiscogsTrack {
    position: Option<String>,
    duration: Option<String>,
}

#[derive(Debug)]
struct Release {
    id: i64,
    discogs: i64,
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    let args = Args::parse()?;
    let token = std::env::var("DISCOGS_TOKEN")
        .map_err(|_| "DISCOGS_TOKEN is required (a Discogs personal token)")?;
    let releases = releases(&args, &read_audit(&args.audit)?)?;
    eprintln!(
        "fetching durations for {} release(s), {} ms apart",
        releases.len(),
        args.pace_ms
    );

    if args.execute {
        if !args.confirm {
            return Err("refusing to write: pass --execute --confirm".into());
        }
        let running = std::process::Command::new("pgrep")
            .args(["-x", "darksoulseek"])
            .output()
            .is_ok_and(|output| !output.stdout.is_empty());
        if running {
            return Err("the app is running; close it before writing durations".into());
        }
        backup(&args.store)?;
    }

    // The core builds reqwest with `rustls-no-provider`; install the provider this tool's client needs.
    dss_core::crypto::install_crypto_provider();
    let client = reqwest::Client::builder()
        .user_agent("darksoulseek-library-repair/1.0")
        .timeout(Duration::from_secs(20))
        .build()?;
    let conn = Connection::open(&args.store)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    create_audit(&conn)?;

    let mut filled = 0;
    let mut failed = Vec::new();
    for (index, release) in releases.iter().enumerate() {
        match fetch(&client, &token, release.discogs).await {
            Ok(tracks) => {
                for (position, millis) in tracks {
                    let changed = conn
                        .execute(
                            "UPDATE tracks SET duration_ms = ?1
                             WHERE release_id = ?2 AND position = ?3 AND duration_ms IS NULL",
                            rusqlite::params![millis, release.id, position],
                        )
                        .unwrap_or(0);
                    filled += changed;
                    if changed == 1 {
                        audit(&conn, release.id, &position, millis)?;
                    }
                }
            }
            Err(error) => failed.push(format!("{} ({}): {error}", release.discogs, release.id)),
        }
        if index % 25 == 0 {
            eprintln!("  {}/{}", index + 1, releases.len());
        }
        tokio::time::sleep(Duration::from_millis(args.pace_ms)).await;
    }
    println!(
        "filled {filled} duration(s) across {} release(s); {} failed",
        releases.len(),
        failed.len()
    );
    for failure in &failed {
        eprintln!("failed: {failure}");
    }
    if !failed.is_empty() {
        return Err(format!("{} release(s) failed", failed.len()).into());
    }
    Ok(())
}

fn read_audit(path: &PathBuf) -> Result<Vec<AuditRow>, BoxError> {
    let body = std::fs::read_to_string(path)?;
    let mut rows = Vec::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        rows.push(serde_json::from_str(line)?);
    }
    Ok(rows)
}

fn releases(args: &Args, audit: &[AuditRow]) -> Result<Vec<Release>, BoxError> {
    let conn = Connection::open(&args.store)?;
    let wanted: BTreeSet<i64> = audit
        .iter()
        .filter(|row| args.classes.contains(&row.class))
        .map(|row| row.release)
        .collect();
    let mut out = Vec::new();
    for id in wanted {
        let discogs: Option<i64> = conn
            .query_row(
                "SELECT discogs_id FROM releases WHERE id = ?1",
                [id],
                |row| row.get(0),
            )
            .unwrap_or(None);
        let Some(discogs) = discogs else {
            continue;
        };
        let missing: i64 = conn.query_row(
            "SELECT count(*) FROM tracks WHERE release_id = ?1 AND outcome = 'filed' AND duration_ms IS NULL",
            [id],
            |row| row.get(0),
        )?;
        if missing > 0 {
            out.push(Release { id, discogs });
        }
    }
    out.truncate(args.limit.unwrap_or(usize::MAX));
    Ok(out)
}

async fn fetch(
    client: &reqwest::Client,
    token: &str,
    discogs: i64,
) -> Result<Vec<(String, i64)>, BoxError> {
    let response = client
        .get(format!("https://api.discogs.com/releases/{discogs}"))
        .header("Authorization", format!("Discogs token={token}"))
        .send()
        .await?;
    if !response.status().is_success() {
        return Err(format!("Discogs answered {}", response.status()).into());
    }
    let body: DiscogsRelease = serde_json::from_str(&response.text().await?)?;
    let mut tracks = Vec::new();
    for track in body.tracklist {
        let Some(position) = track.position else {
            continue;
        };
        let position = position.trim();
        if position.is_empty() {
            continue;
        }
        let Some(duration) = track.duration else {
            continue;
        };
        let Some(millis) = parse_duration(&duration) else {
            continue;
        };
        tracks.push((position.to_owned(), millis));
    }
    Ok(tracks)
}

/// "4:57" or "1:02:03" to milliseconds. Anything else (empty, "?", "—") is no duration.
fn parse_duration(text: &str) -> Option<i64> {
    let parts: Vec<&str> = text.trim().split(':').collect();
    let seconds = match parts.as_slice() {
        [minutes, seconds] => minutes.parse::<i64>().ok()? * 60 + seconds.parse::<i64>().ok()?,
        [hours, minutes, seconds] => {
            hours.parse::<i64>().ok()? * 3600
                + minutes.parse::<i64>().ok()? * 60
                + seconds.parse::<i64>().ok()?
        }
        _ => return None,
    };
    (seconds > 0).then_some(seconds * 1000)
}

fn backup(store: &PathBuf) -> Result<(), BoxError> {
    let stamp = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let backup = PathBuf::from(format!("{}.bak-durations-{stamp}", store.display()));
    std::fs::copy(store, &backup)?;
    for suffix in ["-wal", "-shm"] {
        let from = PathBuf::from(format!("{}{suffix}", store.display()));
        if from.exists() {
            std::fs::copy(
                &from,
                PathBuf::from(format!("{}{suffix}", backup.display())),
            )?;
        }
    }
    println!("store backed up to {}", backup.display());
    Ok(())
}

fn create_audit(conn: &Connection) -> Result<(), BoxError> {
    conn.execute(
        "CREATE TABLE IF NOT EXISTS library_repairs (
            id INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,
            release_id INTEGER NOT NULL, position TEXT NOT NULL,
            old_title TEXT, new_title TEXT, old_path TEXT, new_path TEXT, note TEXT)",
        [],
    )?;
    Ok(())
}

fn audit(conn: &Connection, release: i64, position: &str, millis: i64) -> Result<(), BoxError> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    conn.execute(
        "INSERT INTO library_repairs
           (at, kind, release_id, position, old_title, new_title, old_path, new_path, note)
         VALUES (?1, 'duration', ?2, ?3, NULL, ?4, NULL, NULL, 'Discogs tracklist duration, stored value was NULL')",
        rusqlite::params![i64::try_from(now)?, release, position, millis.to_string()],
    )?;
    Ok(())
}

struct Args {
    store: PathBuf,
    audit: PathBuf,
    classes: BTreeSet<String>,
    limit: Option<usize>,
    pace_ms: u64,
    execute: bool,
    confirm: bool,
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut audit = None;
        let mut classes = BTreeSet::from(["name_wrong".to_owned(), "disagree".to_owned()]);
        let mut limit = None;
        let mut pace_ms = 1100;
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
                "--audit" => {
                    index += 1;
                    audit = Some(PathBuf::from(value(index)?));
                }
                "--classes" => {
                    index += 1;
                    classes = value(index)?.split(',').map(str::to_owned).collect();
                }
                "--limit" => {
                    index += 1;
                    limit = Some(value(index)?.parse()?);
                }
                "--pace-ms" => {
                    index += 1;
                    pace_ms = value(index)?.parse()?;
                }
                "--execute" => execute = true,
                "--confirm" => confirm = true,
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        Ok(Self {
            store: store.ok_or("--store is required")?,
            audit: audit.ok_or("--audit is required (the audit JSONL)")?,
            classes,
            limit,
            pace_ms,
            execute,
            confirm,
        })
    }
}
