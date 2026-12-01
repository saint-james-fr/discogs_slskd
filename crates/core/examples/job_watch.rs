//! A read-only view of the job queue: what is queued, running and failed, so Discogs fetches and the work they
//! trigger can be watched while the app runs. It opens the store through `store::open_read_only`, so a running app
//! keeps writing while this looks.
//!
//! One pass per call, so a shell loop decides when to look — the job runner owns idle waiting, not this.
//!
//! Usage: run the `job_watch` example from `dss-core`, passing the store path as its only argument.

use std::path::PathBuf;

use dss_core::store::open_read_only;
use rusqlite::Connection;

/// Counts per kind and state, plus the most recent failures with the reason that stopped them.
fn pass(path: &std::path::Path) -> rusqlite::Result<()> {
    let conn: Connection = open_read_only(path)
        .map_err(|error| rusqlite::Error::InvalidPath(PathBuf::from(error.to_string())))?;

    let mut summary = conn.prepare(
        "SELECT kind, state, COUNT(*) FROM jobs GROUP BY kind, state ORDER BY kind, state",
    )?;
    let rows = summary
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    if rows.is_empty() {
        report("queue empty");
    }
    for (kind, state, count) in &rows {
        report(&format!("{kind:<22} {state:<8} {count:>6}"));
    }

    let mut failed = conn.prepare(
        "SELECT kind, origin, attempts, max_attempts, COALESCE(last_error, '')
         FROM jobs WHERE state = 'failed' ORDER BY id DESC LIMIT 10",
    )?;
    let failures = failed
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    for (kind, origin, attempts, max_attempts, error) in failures {
        let first_line = error.lines().next().unwrap_or("");
        report(&format!(
            "! {kind} [{origin}] {attempts}/{max_attempts}: {first_line}"
        ));
    }
    Ok(())
}

/// One line out. An example is a tool, so writing to stdout is the point, but keep it in one place.
#[expect(
    clippy::print_stdout,
    reason = "this example exists to print the queue"
)]
fn report(line: &str) {
    println!("{line}");
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let path = std::env::args()
        .nth(1)
        .map(PathBuf::from)
        .ok_or("usage: job_watch <app.db>")?;
    if let Err(error) = pass(&path) {
        report(&format!("could not read {}: {error}", path.display()));
    }
    Ok(())
}
