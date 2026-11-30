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
        name: "rollup agrees with tracks",
        detail: format!("{mismatched} releases disagree"),
        hint: "The list's track counts and status come from a stored rollup. A mismatch means a row can show the \
               wrong number of tracks or the wrong state. Repairing recomputes every stored rollup from the \
               tracks it summarises; no track, source or file is touched.",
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
        name: "every filed track has a file",
        detail: format!("{orphans} filed tracks without a file id"),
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
        name: "no hunt with nothing missing",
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
        name: "no abandoned running jobs",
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
        name: "job payloads are readable",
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
    pub last_error: Option<String>,
    /// Milliseconds since the epoch. `None` for jobs that predate the column.
    pub last_attempt_at: Option<i64>,
    /// When a queued job is due, in milliseconds since the epoch.
    pub run_after: i64,
}

/// The job table, failed first (they are the ones worth reading), then running, then queued.
pub fn job_rows(conn: &Connection) -> Result<Vec<JobRow>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT id, kind, state, attempts, last_error, last_attempt_at, run_after FROM jobs
         ORDER BY CASE state WHEN 'failed' THEN 0 WHEN 'running' THEN 1 ELSE 2 END,
                  CASE WHEN state = 'queued' THEN run_after ELSE -COALESCE(last_attempt_at, 0) END,
                  id DESC",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok(JobRow {
                id: row.get(0)?,
                kind: row.get(1)?,
                state: row.get(2)?,
                attempts: u32::try_from(row.get::<_, i64>(3)?).unwrap_or(0),
                last_error: row.get(4)?,
                last_attempt_at: row.get(5)?,
                run_after: row.get(6)?,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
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
            "- {} {} (attempt {}){}",
            job.kind,
            job.state,
            job.attempts,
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
