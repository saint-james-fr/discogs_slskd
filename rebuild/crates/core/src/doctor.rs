//! Doctor and diagnostics (15.1, 15.4): integrity checks over what the app stores, and one text bundle a user can
//! attach to a bug report. Pure reads; nothing here repairs anything.

use std::fmt::Write as _;
use std::path::Path;

use domain::ReleaseId;
use rusqlite::Connection;

use crate::release::repair::mismatched_rollups;
use crate::stats::{Statistics, statistics};
use crate::store::StoreError;

/// How many log lines the bundle carries. Enough to see what happened, small enough to paste.
pub const LOG_TAIL_LINES: usize = 200;

/// One integrity finding. `Ok` means checked and fine, which is worth saying too.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Check {
    /// Stable id, so a page can offer the one action this finding has.
    pub id: &'static str,
    pub name: &'static str,
    pub detail: String,
    /// What the finding means and what to do about it, in the user's words.
    pub hint: &'static str,
    pub ok: bool,
}

/// The doctor's report: every check, and whether the store is trustworthy.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Health {
    pub checks: Vec<Check>,
}

impl Health {
    #[must_use]
    pub fn ok(&self) -> bool {
        self.checks.iter().all(|check| check.ok)
    }
}

/// Runs every integrity check. Each one is a query the app would fail on if it were wrong, so a clean report means
/// the store can be read by the pages the user has.
pub fn health(conn: &Connection) -> Result<Health, StoreError> {
    let mut checks = Vec::new();

    // The stored rollup must agree with the tracks it summarises. This is the invariant the list pages rely on.
    let mismatched = mismatched_rollups(conn)?.len();
    checks.push(Check {
        id: "rollup",
        name: "Track counts",
        detail: format!("{mismatched} releases disagree"),
        hint: "The counts and statuses in your library are out of date. Repairing recalculates them from each \
               release's tracklist — nothing is downloaded, moved or deleted.",
        ok: mismatched == 0,
    });

    // A filed track with no file id, or a file id with a missing track, means a half-written save.
    let orphans: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tracks WHERE outcome = 'filed' AND filed_file_id IS NULL",
        [],
        |row| row.get(0),
    )?;
    checks.push(Check {
        id: "filed-tracks",
        name: "Filed tracks",
        detail: format!("{orphans} without a file id"),
        hint: "A track marked as filed with no file is a half-written save: it reads as in the library but has \
               nothing to open. It cannot be repaired from the database alone; report it with a diagnostics \
               bundle if it stays.",
        ok: orphans == 0,
    });

    // A hunting release with nothing missing is a hunt that should have ended; the domain refuses to build one. The
    // count comes from the tracks, not the stored rollup, or a corrupt rollup would hide the same corruption twice.
    let stuck: i64 = conn.query_row(
        "SELECT COUNT(*) FROM releases r WHERE r.hunt = 'hunting' AND NOT EXISTS (
            SELECT 1 FROM tracks t WHERE t.release_id = r.id AND t.wanted = 1 AND t.outcome = 'missing')",
        [],
        |row| row.get(0),
    )?;
    checks.push(Check {
        id: "stuck-hunts",
        name: "Hunts",
        detail: format!("{stuck} releases hunting with nothing missing"),
        hint: "A hunt whose wanted tracks are all filed should have ended. It is harmless to the library but \
               keeps a search slot another release could use; stopping it from its release page ends it.",
        ok: stuck == 0,
    });

    // Running jobs whose lease expired are re-claimed by the queue, so a pile of them means a stuck runner.
    let stale: i64 = conn.query_row(
        "SELECT COUNT(*) FROM jobs WHERE state = 'running' AND lease_until IS NOT NULL AND lease_until <=
            (SELECT COALESCE(MAX(at), 0) FROM release_history)",
        [],
        |row| row.get(0),
    )?;
    checks.push(Check {
        id: "stale-jobs",
        name: "Job leases",
        detail: format!("{stale} running jobs past their lease"),
        hint: "The queue reclaims a run whose lease expired, so one is normal after a crash. A pile that keeps \
               growing means the job runner is not finishing, which delays everything queued behind it.",
        ok: stale == 0,
    });

    // An unreadable payload fails its job rather than panicking the runner; a batch means a schema drift.
    let unreadable: i64 = conn.query_row(
        "SELECT COUNT(*) FROM jobs WHERE state = 'failed' AND last_error LIKE 'unreadable payload%'",
        [],
        |row| row.get(0),
    )?;
    checks.push(Check {
        id: "job-payloads",
        name: "Job payloads",
        detail: format!("{unreadable} jobs failed on an unreadable payload"),
        hint: "A job whose payload could not be decoded failed before it did anything. It means this version \
               wrote a job shape it cannot read back; updating the app, or reporting it with a bundle, is the fix.",
        ok: unreadable == 0,
    });

    Ok(Health { checks })
}

/// One job row, as the diagnostics page lists it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobRow {
    pub id: i64,
    pub kind: String,
    pub state: String,
    pub attempts: u32,
    pub max_attempts: u32,
    /// Who asked: `user`, `auto` or `background`.
    pub origin: String,
    pub last_error: Option<String>,
    /// Milliseconds since the epoch. `None` for jobs that predate the column.
    pub last_attempt_at: Option<i64>,
    /// When a queued job is due, in milliseconds since the epoch.
    pub run_after: i64,
    /// The release the job works on, when it names one.
    pub release: Option<i64>,
    pub release_artist: Option<String>,
    pub release_title: Option<String>,
}

/// The job table, failed first (they are the ones worth reading), then running, then queued.
pub fn job_rows(conn: &Connection) -> Result<Vec<JobRow>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT j.id, j.kind, j.state, j.attempts, j.max_attempts, j.origin, j.last_error,
                j.last_attempt_at, j.run_after, j.release_id, r.artist, r.title
         FROM jobs j LEFT JOIN releases r ON r.id = j.release_id
         ORDER BY CASE j.state WHEN 'failed' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
                  CASE WHEN j.state = 'queued' THEN j.run_after ELSE -COALESCE(j.last_attempt_at, 0) END,
                  j.id DESC",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(JobRow {
                id: row.get(0)?,
                kind: row.get(1)?,
                state: row.get(2)?,
                attempts: u32::try_from(row.get::<_, i64>(3)?).unwrap_or(0),
                max_attempts: u32::try_from(row.get::<_, i64>(4)?).unwrap_or(u32::MAX),
                origin: row.get(5)?,
                last_error: row.get(6)?,
                last_attempt_at: row.get(7)?,
                run_after: row.get(8)?,
                release: row.get(9)?,
                release_artist: row.get(10)?,
                release_title: row.get(11)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Jobs that are the same problem: one release, one kind, one failure reason. The Jobs page groups these instead of
/// listing every row, so 900 failures from one bad request read as one line, not 900.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JobGroup {
    pub state: String,
    /// `warning` for an expected hunt outcome (no source, no peer), `error` for anything the app could not do.
    pub severity: &'static str,
    pub kind: String,
    /// The common origin, or `mixed` when the group holds more than one.
    pub origin: String,
    pub release: Option<i64>,
    pub release_artist: Option<String>,
    pub release_title: Option<String>,
    pub count: u32,
    /// The furthest attempt reached, and the budget it had.
    pub attempts: u32,
    pub max_attempts: u32,
    pub last_error: Option<String>,
    /// The latest attempt in the group, in milliseconds since the epoch.
    pub last_attempt_at: Option<i64>,
    /// When the earliest queued job is due, in milliseconds since the epoch.
    pub run_after: i64,
}

/// The queue as the Jobs page reads it: totals for the filters, and one row per problem.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Jobs {
    pub total: u32,
    pub failed: u32,
    pub running: u32,
    pub queued: u32,
    pub groups: Vec<JobGroup>,
}

/// Groups the queue by release and kind: one row per problem a user can act on, not one per failed attempt. The
/// reason shown is the latest attempt's, because that is the one that still applies.
pub fn job_groups(conn: &Connection) -> Result<Jobs, StoreError> {
    let mut statement = conn.prepare_cached(
        "WITH ranked AS (
             SELECT j.state, j.kind, j.origin, j.release_id, j.last_error,
                    COUNT(*) OVER w AS n,
                    MIN(j.origin) OVER w AS min_origin,
                    MAX(j.origin) OVER w AS max_origin,
                    MAX(j.attempts) OVER w AS attempts,
                    MAX(j.max_attempts) OVER w AS max_attempts,
                    MIN(j.run_after) OVER w AS run_after,
                    MAX(j.last_attempt_at) OVER w AS last_attempt_at,
                    ROW_NUMBER() OVER (w ORDER BY COALESCE(j.last_attempt_at, 0) DESC, j.id DESC) AS rn
             FROM jobs j
             WINDOW w AS (PARTITION BY j.state, j.kind, j.release_id)
         )
         SELECT r.state, r.kind,
                CASE WHEN r.min_origin = r.max_origin THEN r.min_origin ELSE 'mixed' END,
                r.release_id, rel.artist, rel.title,
                r.n, r.attempts, r.max_attempts, r.last_error, r.last_attempt_at, r.run_after
         FROM ranked r LEFT JOIN releases rel ON rel.id = r.release_id
         WHERE r.rn = 1
         ORDER BY CASE r.state WHEN 'failed' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
                  CASE WHEN r.state = 'queued' THEN r.run_after
                       ELSE -COALESCE(r.last_attempt_at, 0) END,
                  r.n DESC, r.kind, r.release_id",
    )?;
    let rows = statement
        .query_map([], |row| {
            let state: String = row.get(0)?;
            let last_error: Option<String> = row.get(9)?;
            Ok(JobGroup {
                severity: severity_of(&state, last_error.as_deref()),
                state,
                kind: row.get(1)?,
                origin: row.get(2)?,
                release: row.get(3)?,
                release_artist: row.get(4)?,
                release_title: row.get(5)?,
                count: u32::try_from(row.get::<_, i64>(6)?).unwrap_or(u32::MAX),
                attempts: u32::try_from(row.get::<_, i64>(7)?).unwrap_or(u32::MAX),
                max_attempts: u32::try_from(row.get::<_, i64>(8)?).unwrap_or(u32::MAX),
                last_error,
                last_attempt_at: row.get(10)?,
                run_after: row.get(11)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let sum = |state: &str| {
        rows.iter()
            .filter(|group| group.state == state)
            .map(|group| group.count)
            .sum()
    };
    Ok(Jobs {
        total: sum("failed") + sum("running") + sum("queued"),
        failed: sum("failed"),
        running: sum("running"),
        queued: sum("queued"),
        groups: rows,
    })
}

/// A hunt that found nothing is not the same as a job that broke. These are the refusals that mean "there is
/// nothing to take", which the release timeline already carries; the monitor shows them as warnings.
const EXPECTED_FAILURES: [&str; 6] = [
    "no source can download the wanted tracks",
    "no peer answered",
    "appears to be offline",
    "user is offline",
    "not sharing",
    "queue timed out",
];

fn severity_of(state: &str, error: Option<&str>) -> &'static str {
    if state != "failed" {
        return "none";
    }
    let Some(error) = error else {
        return "error";
    };
    let error = error.to_ascii_lowercase();
    if EXPECTED_FAILURES
        .iter()
        .any(|needle| error.contains(needle))
    {
        "warning"
    } else {
        "error"
    }
}

/// The last `lines` lines of a file, or `None` when it does not exist. Reads the whole file: the log is trimmed by
/// the appender's own rotation, and a few megabytes is a cheap read next to a bug report.
#[must_use]
pub fn log_tail(path: &Path, lines: usize) -> Option<String> {
    let text = std::fs::read_to_string(path).ok()?;
    let all: Vec<&str> = text.lines().collect();
    let start = all.len().saturating_sub(lines);
    Some(all[start..].join("\n"))
}

/// The whole diagnostics bundle: the health checks, the statistics, the job table, the database size and both log
/// tails. One string, so a caller can save it or show it.
pub fn bundle(
    conn: &Connection,
    data_dir: &Path,
    log_path: &Path,
    slskd_log_path: &Path,
) -> Result<String, StoreError> {
    let health = health(conn)?;
    let stats = statistics(conn)?;
    let jobs = job_rows(conn)?;
    Ok(render(
        &health,
        &stats,
        &jobs,
        data_dir,
        log_path,
        slskd_log_path,
    ))
}

fn render(
    health: &Health,
    stats: &Statistics,
    jobs: &[JobRow],
    data_dir: &Path,
    log_path: &Path,
    slskd_log_path: &Path,
) -> String {
    let mut out = String::new();
    let _ = writeln!(out, "darksoulseek diagnostics");
    let _ = writeln!(out, "data directory: {}", data_dir.display());
    let _ = writeln!(out, "database: {} bytes", database_bytes(data_dir));
    let _ = writeln!(out);

    let _ = writeln!(
        out,
        "## health: {}",
        if health.ok() { "ok" } else { "attention" }
    );
    for check in &health.checks {
        let _ = writeln!(
            out,
            "- [{}] {}: {}",
            if check.ok { "ok" } else { "!!" },
            check.name,
            check.detail
        );
    }
    let _ = writeln!(out);

    let _ = writeln!(out, "## releases: {}", stats.accounting.total);
    let _ = writeln!(
        out,
        "- in library {}, not hunted {}, searched with no match {}, waiting on you {}, working {}",
        stats.accounting.in_library,
        stats.accounting.not_hunted,
        stats.accounting.searched_no_match,
        stats.accounting.waiting_on_you,
        stats.accounting.working
    );
    for (status, count) in &stats.funnel {
        let _ = writeln!(out, "- {status:?}: {count}");
    }
    let _ = writeln!(out);

    let _ = writeln!(out, "## jobs: {}", jobs.len());
    for job in jobs {
        let _ = writeln!(
            out,
            "- [{}] {} {} (attempt {}/{}){}",
            job.origin,
            job.kind,
            job.state,
            job.attempts,
            job.max_attempts,
            job.last_error
                .as_ref()
                .map(|error| format!(": {error}"))
                .unwrap_or_default()
        );
    }
    let _ = writeln!(out);

    let _ = writeln!(out, "## log tail");
    let _ = writeln!(
        out,
        "{}",
        log_tail(log_path, LOG_TAIL_LINES).unwrap_or_else(|| "(no log file)".to_owned())
    );
    let _ = writeln!(out);

    let _ = writeln!(out, "## slskd log tail");
    let _ = writeln!(
        out,
        "{}",
        log_tail(slskd_log_path, LOG_TAIL_LINES)
            .unwrap_or_else(|| "(no slskd log file)".to_owned())
    );
    out
}

fn database_bytes(data_dir: &Path) -> u64 {
    std::fs::metadata(data_dir.join("app.db")).map_or(0, |meta| meta.len())
}

/// Writes the bundle to `path` and returns it. The write lives in core because that is where the app keeps file
/// writes (the shell is not allowed to call `fs::write`).
pub fn write_bundle(text: &str, path: &Path) -> Result<(), crate::library::LibraryError> {
    crate::library::write_text_file(path, text)
}

/// A release the doctor can name in a report, so a finding is actionable.
#[must_use]
pub fn describe_release(id: ReleaseId) -> String {
    format!("release {}", id.0)
}
