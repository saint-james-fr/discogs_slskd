//! The one-time corpus recorder. **Not part of any check, never run by a test.**
//!
//! It copies nothing and writes nothing into the app's data: the store is opened read-only, and the only writes are
//! the committed fixtures under `crates/core/tests/fixtures/corpus/`. It searches through the real slskd the user
//! authorized for this capture, freezes every peer answer, and stops. There is no recurring live suite: the corpus
//! is the contract.
//!
//! Each search is appended to `offers/live.jsonl` as soon as it lands, so a capture that dies halfway keeps what it
//! has. Re-running truncates and starts over; the sample is deterministic for a given store and `--seed`.
//!
//! Usage, from the repo root (the key is read from the environment, never from an argument):
//!
//! ```text
//! DSS_RECORD_CORPUS=1 \
//! DSS_SLSKD_URL=http://127.0.0.1:5230 \
//! DSS_SLSKD_API_KEY=… \
//! cargo run -q -p dss-core --example record_corpus -- \
//!   --store "$HOME/Library/Application Support/com.darksoulseek.rebuild/app.db" \
//!   --captured-on 2026-11-27 --slskd-version 0.26.2.0 --confirm
//! ```
//!
//! The sample is 25 release searches and 10 track searches, drawn from the repaired-name releases, the releases
//! that already have sources, and the rest of the collection.

#![expect(
    clippy::print_stdout,
    clippy::print_stderr,
    reason = "a one-time tool reports its progress and what it wrote"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "the recorder is the one fenced tool: it reads its configuration from the environment, sleeps while slskd answers, and writes the committed fixtures"
)]

use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::Duration;

use dss_core::slskd::{HttpSlskd, SearchId, SearchRequest, Slskd, SlskdApiKey};
use dss_core::store::open_read_only;
use dss_testkit::corpus::{Exception, FileRecord, FiledRecord, Manifest, OfferRecord, SearchMode};
use reqwest::Url;
use rusqlite::Connection;

const DEFAULT_RELEASES: usize = 25;
const DEFAULT_TRACKS: usize = 10;
/// slskd's window is longer than most searches need; a capture only wants the answers.
const IDLE_TIMEOUT: Duration = Duration::from_secs(8);
const RESPONSE_LIMIT: u32 = 250;
const FILE_LIMIT: u32 = 10_000;
const POLL: Duration = Duration::from_millis(500);
const POLLS: usize = 100;
/// One search can never hold the whole run: a stuck search is reported and the next one starts.
const SEARCH_DEADLINE: Duration = Duration::from_secs(90);

type BoxError = Box<dyn Error>;

#[derive(Debug)]
struct Args {
    store: PathBuf,
    out: PathBuf,
    captured_on: String,
    slskd_version: String,
    seed: u64,
    releases: usize,
    tracks: usize,
    filed_only: bool,
}

#[tokio::main]
async fn main() -> Result<(), BoxError> {
    if std::env::var("DSS_RECORD_CORPUS").as_deref() != Ok("1") {
        return Err(
            "refusing to run: set DSS_RECORD_CORPUS=1 (one-time capture, never part of a check)"
                .into(),
        );
    }
    let args = Args::parse()?;
    if !args.filed_only && args.captured_on.is_empty() {
        return Err("--captured-on YYYY-MM-DD is required".into());
    }
    if args.filed_only {
        // A refresh after a library repair: the offered corpus stays frozen, only the library's own rows move.
        let conn = open_read_only(&args.store)?;
        refresh_filed(&args.out, &conn)?;
        return Ok(());
    }
    let base = Url::parse(&env("DSS_SLSKD_URL")?)?;
    let key = SlskdApiKey::new(env("DSS_SLSKD_API_KEY")?);
    let slskd = HttpSlskd::new(base, &key)?;
    let status = slskd.server().await?;
    if !status.logged_in {
        return Err(format!(
            "slskd is not logged in ({}); a capture needs the network",
            status.state
        )
        .into());
    }
    println!(
        "slskd {} - recording with seed {}",
        args.slskd_version, args.seed
    );

    let conn = open_read_only(&args.store)?;
    let release_queries = sample_releases(&conn, args.seed, args.releases)?;
    let track_queries = sample_tracks(&conn, args.seed, args.tracks)?;
    prepare(&args.out)?;
    println!(
        "sampled {} release searches and {} track searches",
        release_queries.len(),
        track_queries.len()
    );

    let mut peers: BTreeMap<String, String> = BTreeMap::new();
    let mut captured = 0;
    let total = release_queries.len() + track_queries.len();
    let mut done = 0;
    for (index, (discogs, query)) in release_queries.iter().enumerate() {
        done += 1;
        let label = format!("release-{:02}", index + 1);
        if capture_one(
            &slskd,
            &args.out,
            &mut peers,
            SearchMode::Release,
            &label,
            query,
            *discogs,
        )
        .await?
        {
            captured += 1;
        }
        eprintln!("[{done}/{total}] {label} {query:?}");
    }
    for (index, (discogs, query)) in track_queries.iter().enumerate() {
        done += 1;
        let label = format!("track-{:02}", index + 1);
        if capture_one(
            &slskd,
            &args.out,
            &mut peers,
            SearchMode::Track,
            &label,
            query,
            *discogs,
        )
        .await?
        {
            captured += 1;
        }
        eprintln!("[{done}/{total}] {label} {query:?}");
    }
    if captured == 0 {
        return Err("no search answered; nothing to write".into());
    }

    finalize(&args, &conn)?;
    Ok(())
}

impl Args {
    fn parse() -> Result<Self, BoxError> {
        let argv: Vec<String> = std::env::args().skip(1).collect();
        let mut store = None;
        let mut out = PathBuf::from(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/corpus"
        ));
        let mut captured_on = None;
        let mut slskd_version = String::from("unknown");
        let mut seed = 2026_1127_u64;
        let mut releases = DEFAULT_RELEASES;
        let mut tracks = DEFAULT_TRACKS;
        let mut confirm = false;
        let mut filed_only = false;
        let mut index = 0;
        let argv_ref = &argv;
        while index < argv.len() {
            let flag = argv[index].as_str();
            let value = |at: usize| -> Result<&String, BoxError> {
                argv_ref
                    .get(at)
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
                "--captured-on" => {
                    index += 1;
                    captured_on = Some(value(index)?.clone());
                }
                "--slskd-version" => {
                    index += 1;
                    slskd_version.clone_from(value(index)?);
                }
                "--seed" => {
                    index += 1;
                    seed = value(index)?.parse()?;
                }
                "--releases" => {
                    index += 1;
                    releases = value(index)?.parse()?;
                }
                "--tracks" => {
                    index += 1;
                    tracks = value(index)?.parse()?;
                }
                "--confirm" => confirm = true,
                "--filed-only" => filed_only = true,
                other => return Err(format!("unknown argument {other}").into()),
            }
            index += 1;
        }
        if !confirm && !filed_only {
            return Err("refusing to run: pass --confirm (this asks the real network)".into());
        }
        Ok(Self {
            store: store.ok_or("--store is required (a read-only copy is fine)")?,
            out,
            captured_on: captured_on.unwrap_or_default(),
            slskd_version,
            seed,
            releases,
            tracks,
            filed_only,
        })
    }
}

/// Rewrite the library's own fixtures from the store: the filed ground truth, and the rows that still do not
/// verify (the reviewed baseline). The offered searches are left untouched.
fn refresh_filed(out: &Path, conn: &Connection) -> Result<(), BoxError> {
    let root = library_root(conn).ok();
    let filed = filed_records(conn, root.as_deref())?;
    let exceptions: Vec<Exception> = filed
        .iter()
        .filter(|record| {
            !domain::search::verified_match(
                &record.path,
                &record.title,
                Some(&record.artist),
                None,
                None,
            )
        })
        .map(|record| Exception {
            discogs: record.discogs,
            path: record.path.clone(),
            reason: "the stored title does not verify against the filed file (reviewed 2026-11-27)"
                .to_owned(),
            evidence: "library_audit/golden after the title/name repair".to_owned(),
        })
        .collect();
    std::fs::create_dir_all(out)?;
    write_lines(&out.join("filed-ground-truth.jsonl"), &filed)?;
    std::fs::write(
        out.join("exceptions.json"),
        serde_json::to_string_pretty(&exceptions)? + "\n",
    )?;
    println!(
        "refreshed {} filed path(s); {} exception(s)",
        filed.len(),
        exceptions.len()
    );
    Ok(())
}

fn prepare(out: &Path) -> Result<(), BoxError> {
    std::fs::create_dir_all(out.join("offers"))?;
    std::fs::write(out.join("offers/live.jsonl"), "")?;
    Ok(())
}

/// One search, appended as it lands. `Ok(true)` means something was captured.
async fn capture_one(
    slskd: &impl Slskd,
    out: &Path,
    peers: &mut BTreeMap<String, String>,
    mode: SearchMode,
    search: &str,
    query: &str,
    discogs: Option<i64>,
) -> Result<bool, BoxError> {
    let answers = match tokio::time::timeout(SEARCH_DEADLINE, search_once(slskd, query)).await {
        Ok(Ok(answers)) => answers,
        Ok(Err(error)) => {
            println!("{search} {query:?} failed: {error}");
            return Ok(false);
        }
        Err(_) => {
            println!(
                "{search} {query:?} timed out after {} s",
                SEARCH_DEADLINE.as_secs()
            );
            return Ok(false);
        }
    };
    if answers.is_empty() {
        println!("{search} {query:?} -> no answers");
        return Ok(false);
    }
    let files: usize = answers.iter().map(|answer| answer.files.len()).sum();
    println!(
        "{search} {mode:?} {query:?} -> {} peers, {files} files",
        answers.len()
    );

    let mut lines = String::new();
    for answer in &answers {
        let directory = answer
            .files
            .first()
            .map(|file| domain::search::directory_of(&file.path).to_owned())
            .unwrap_or_default();
        let record = OfferRecord {
            search: search.to_owned(),
            mode,
            query: query.to_owned(),
            discogs,
            peer: alias_for(peers, &answer.peer.0),
            directory,
            free_slot: answer.free_slot,
            upload_speed: answer.upload_speed,
            queue_length: answer.queue_length,
            files: answer.files.iter().map(FileRecord::of).collect(),
            expect: None,
        };
        lines.push_str(&serde_json::to_string(&record)?);
        lines.push('\n');
    }
    let mut file = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(out.join("offers/live.jsonl"))?;
    file.write_all(lines.as_bytes())?;
    file.flush()?;
    Ok(true)
}

fn alias_for(peers: &mut BTreeMap<String, String>, name: &str) -> String {
    if let Some(alias) = peers.get(name) {
        return alias.clone();
    }
    let alias = format!("peer-{:02}", peers.len() + 1);
    peers.insert(name.to_owned(), alias.clone());
    alias
}

async fn search_once(
    slskd: &impl Slskd,
    query: &str,
) -> Result<Vec<domain::search::PeerAnswer>, BoxError> {
    let id = SearchId::fresh();
    let request = SearchRequest {
        id: id.clone(),
        text: query.to_owned(),
        idle_timeout: IDLE_TIMEOUT,
        response_limit: RESPONSE_LIMIT,
        file_limit: FILE_LIMIT,
    };
    let mut started = false;
    for attempt in 0..3_u32 {
        if slskd.start_search(&request).await.is_ok() {
            started = true;
            break;
        }
        tokio::time::sleep(Duration::from_secs(2 + u64::from(attempt) * 2)).await;
    }
    if !started {
        if let Err(error) = slskd.delete_search(&id).await {
            println!("deleting search {id} failed: {error}");
        }
        return Err("slskd refused the search three times".into());
    }
    let mut complete = false;
    for _ in 0..POLLS {
        match slskd.search(&id).await {
            Ok(progress) if progress.complete => {
                complete = true;
                break;
            }
            Ok(_) => tokio::time::sleep(POLL).await,
            Err(error) => {
                if let Err(stop) = slskd.stop_search(&id).await {
                    println!("stopping search {id} failed: {stop}");
                }
                if let Err(delete) = slskd.delete_search(&id).await {
                    println!("deleting search {id} failed: {delete}");
                }
                return Err(error.into());
            }
        }
    }
    if !complete && let Err(error) = slskd.stop_search(&id).await {
        println!("stopping search {id} failed: {error}");
    }
    // slskd writes the responses a moment after it marks the search complete.
    tokio::time::sleep(Duration::from_secs(1)).await;
    let answers = slskd.responses(&id).await.unwrap_or_default();
    if let Err(error) = slskd.delete_search(&id).await {
        println!("deleting search {id} failed: {error}");
    }
    Ok(answers)
}

/// The release searches, in the order they will be sent: repaired names, then sourced releases, then the rest.
fn sample_releases(
    conn: &Connection,
    seed: u64,
    wanted: usize,
) -> Result<Vec<(Option<i64>, String)>, BoxError> {
    let sql = "SELECT id, discogs_id, artist, title FROM releases
               WHERE artist <> '' AND artist <> 'Various' AND title <> ''
                 AND track_count BETWEEN 1 AND 30
               ORDER BY id";
    let rows = conn
        .prepare(sql)?
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, Option<i64>>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let repairs: BTreeSet<i64> = conn
        .prepare("SELECT DISTINCT release_id FROM title_repairs")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let sourced: BTreeSet<i64> = conn
        .prepare("SELECT DISTINCT release_id FROM sources")?
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;

    let mut random = Rng::seeded(seed);
    let mut shuffled = rows;
    random.shuffle(&mut shuffled);
    let mut picked = Vec::new();
    let mut seen = BTreeSet::new();
    let take = |candidates: &[(i64, Option<i64>, String, String)],
                picked: &mut Vec<(Option<i64>, String)>,
                seen: &mut BTreeSet<i64>,
                limit: usize| {
        for (id, discogs, artist, title) in candidates {
            if picked.len() >= limit || seen.contains(id) {
                continue;
            }
            seen.insert(*id);
            picked.push((*discogs, query_of(artist, title)));
        }
    };
    let group = |set: &BTreeSet<i64>, shuffled: &[(i64, Option<i64>, String, String)]| {
        shuffled
            .iter()
            .filter(|(id, _, _, _)| set.contains(id))
            .cloned()
            .collect::<Vec<_>>()
    };
    let repair_rows = group(&repairs, &shuffled);
    let sourced_rows = group(&sourced, &shuffled);
    take(&repair_rows, &mut picked, &mut seen, wanted.min(5));
    take(&sourced_rows, &mut picked, &mut seen, wanted.min(10));
    take(&shuffled, &mut picked, &mut seen, wanted);
    picked.retain(|(_, query)| query.len() >= 5);
    Ok(picked)
}

/// The track searches: wanted, missing tracks from the collection, one query each.
fn sample_tracks(
    conn: &Connection,
    seed: u64,
    wanted: usize,
) -> Result<Vec<(Option<i64>, String)>, BoxError> {
    let sql = "SELECT r.discogs_id, r.artist, t.title FROM tracks t JOIN releases r ON r.id = t.release_id
               WHERE t.wanted = 1 AND t.outcome = 'missing'
                 AND length(t.title) BETWEEN 4 AND 60
                 AND r.artist <> '' AND r.artist <> 'Various'
               ORDER BY r.id, t.position";
    let rows = conn
        .prepare(sql)?
        .query_map([], |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut random = Rng::seeded(seed ^ 0x5eed);
    let mut shuffled = rows;
    random.shuffle(&mut shuffled);
    let mut picked = Vec::new();
    let mut seen = BTreeSet::new();
    for (discogs, artist, title) in shuffled {
        if picked.len() >= wanted {
            break;
        }
        let query = query_of(&artist, &title);
        if query.len() < 5 || !seen.insert(query.to_lowercase()) {
            continue;
        }
        picked.push((discogs, query));
    }
    Ok(picked)
}

fn query_of(artist: &str, title: &str) -> String {
    let text = format!("{artist} {title}");
    let mut query = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if query.chars().count() > 100 {
        query = query.chars().take(100).collect();
    }
    query.trim().to_owned()
}

fn finalize(args: &Args, conn: &Connection) -> Result<(), BoxError> {
    let offers = read_offers(&args.out.join("offers/live.jsonl"))?;
    let peers: BTreeSet<&str> = offers.iter().map(|offer| offer.peer.as_str()).collect();
    let release_searches = offers
        .iter()
        .filter(|offer| offer.mode == SearchMode::Release)
        .map(|offer| offer.search.as_str())
        .collect::<BTreeSet<_>>()
        .len();
    let track_searches = offers
        .iter()
        .filter(|offer| offer.mode == SearchMode::Track)
        .map(|offer| offer.search.as_str())
        .collect::<BTreeSet<_>>()
        .len();
    let root = library_root(conn).ok();
    let filed = filed_records(conn, root.as_deref())?;
    let manifest = Manifest {
        captured_on: args.captured_on.clone(),
        slskd_version: args.slskd_version.clone(),
        seed: args.seed,
        release_searches: u32::try_from(release_searches)?,
        track_searches: u32::try_from(track_searches)?,
        offers: u32::try_from(offers.len())?,
        peers: u32::try_from(peers.len())?,
        files: u32::try_from(offers.iter().map(|offer| offer.files.len()).sum::<usize>())?,
        store: "com.darksoulseek.rebuild/app.db, read-only".to_owned(),
        note:
            "One-time capture, never refreshed automatically. Re-run only by editing this manifest."
                .to_owned(),
    };

    write_lines(&args.out.join("filed-ground-truth.jsonl"), &filed)?;
    std::fs::write(
        args.out.join("MANIFEST.json"),
        serde_json::to_string_pretty(&manifest)? + "\n",
    )?;
    let exceptions = args.out.join("exceptions.json");
    if !exceptions.exists() {
        std::fs::write(&exceptions, "[]\n")?;
    }
    println!(
        "wrote {} offers ({} peers, {} files), {} filed paths to {}",
        manifest.offers,
        manifest.peers,
        manifest.files,
        filed.len(),
        args.out.display()
    );
    Ok(())
}

fn read_offers(path: &Path) -> Result<Vec<OfferRecord>, BoxError> {
    let body = std::fs::read_to_string(path)?;
    let mut offers = Vec::new();
    for line in body.lines().filter(|line| !line.trim().is_empty()) {
        match serde_json::from_str::<OfferRecord>(line) {
            Ok(offer) => offers.push(offer),
            Err(error) => println!("skipping an unreadable offer line: {error}"),
        }
    }
    Ok(offers)
}

fn write_lines<T: serde::Serialize>(path: &Path, records: &[T]) -> Result<(), BoxError> {
    let mut body = String::new();
    for record in records {
        body.push_str(&serde_json::to_string(record)?);
        body.push('\n');
    }
    std::fs::write(path, body)?;
    Ok(())
}

/// The library root, stripped from filed paths so no fixture carries the user's absolute path.
fn library_root(conn: &Connection) -> Result<String, BoxError> {
    let root: String = conn.query_row(
        "SELECT value FROM settings WHERE key = 'folders.library'",
        [],
        |row| row.get(0),
    )?;
    Ok(root)
}

fn filed_records(conn: &Connection, root: Option<&str>) -> Result<Vec<FiledRecord>, BoxError> {
    let sql = "SELECT r.discogs_id, r.artist, t.title, t.duration_ms, t.filed_path
               FROM tracks t JOIN releases r ON r.id = t.release_id
               WHERE t.outcome = 'filed' AND t.filed_path IS NOT NULL AND t.filed_path <> ''
               ORDER BY r.id, t.position";
    let rows = conn
        .prepare(sql)?
        .query_map([], |row| {
            Ok((
                row.get::<_, Option<i64>>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<i64>>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .filter(|(_, _, _, _, path)| !path.contains("darksoulseek-placeholder"))
        .map(|(discogs, artist, title, duration_ms, path)| FiledRecord {
            discogs,
            artist,
            title,
            duration_ms,
            path: relative_to_root(&path, root),
        })
        .collect())
}

fn relative_to_root(path: &str, root: Option<&str>) -> String {
    if let Some(root) = root
        && let Some(rest) = path.strip_prefix(root.trim_end_matches('/'))
    {
        return rest.trim_start_matches('/').to_owned();
    }
    match path.find("/library/") {
        Some(at) => path[at + "/library/".len()..].to_owned(),
        None => path
            .rsplit('/')
            .take(2)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("/"),
    }
}

fn env(name: &str) -> Result<String, BoxError> {
    std::env::var(name).map_err(|_| format!("{name} is required").into())
}

/// A tiny deterministic generator: the same seed and store give the same sample on every machine.
struct Rng(u64);

impl Rng {
    fn seeded(seed: u64) -> Self {
        Self(seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1))
    }

    fn next(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0 >> 33
    }

    fn shuffle<T>(&mut self, items: &mut [T]) {
        for index in (1..items.len()).rev() {
            let span = u64::try_from(index + 1).unwrap_or(u64::MAX);
            let swap = usize::try_from(self.next() % span).unwrap_or(0);
            items.swap(index, swap);
        }
    }
}
