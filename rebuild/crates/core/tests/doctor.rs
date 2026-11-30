//! Doctor and diagnostics (`doctor`, `diagnostics_bundle_contents`, `log-excerpt`, `slskd-log`): the checks catch a
//! store that disagrees with itself, and the bundle carries what a bug report needs.
#![cfg(test)]
#![expect(
    clippy::disallowed_methods,
    reason = "the fixtures are log files the bundle reads; a test is the one place that may write them"
)]

use std::path::PathBuf;

use domain::{ReleaseBuilder, ReleaseId};
use dss_core::doctor::{LOG_TAIL_LINES, bundle, health, log_tail};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;
use rusqlite::Connection;

fn store() -> Connection {
    let conn = open_in_memory().unwrap();
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2"])
        .filed("1", domain::FileId(1))
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();
    conn
}

fn temp_dir() -> PathBuf {
    let dir = std::env::temp_dir().join(format!("dss-doctor-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn a_healthy_store_reports_ok() {
    let conn = store();
    let report = health(&conn).unwrap();

    assert!(report.ok(), "{:?}", report.checks);
    assert_eq!(report.checks.len(), 5, "every check ran");
    assert!(
        report.checks.iter().all(|check| !check.detail.is_empty()),
        "each check says what it found, not just a verdict"
    );
    assert!(
        report
            .checks
            .iter()
            .all(|check| !check.id.is_empty() && !check.hint.is_empty()),
        "each check can be acted on and explained"
    );
}

#[test]
fn a_rollup_that_disagrees_with_its_tracks_is_caught() {
    let conn = store();
    // Corrupt the stored rollup the way a half-written save would.
    conn.execute("UPDATE releases SET filed_count = 2 WHERE id = 1", [])
        .unwrap();

    let report = health(&conn).unwrap();

    assert!(!report.ok());
    let rollup = report
        .checks
        .iter()
        .find(|check| check.name == "rollup agrees with tracks")
        .unwrap();
    assert!(!rollup.ok);
    assert!(rollup.detail.contains('1'), "it names how many disagree");
}

#[test]
fn a_hunt_with_nothing_missing_is_caught() {
    let conn = open_in_memory().unwrap();
    // Everything wanted is filed, so nothing is missing; the release is then marked as hunting anyway.
    let release = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2"])
        .filed("1", domain::FileId(1))
        .filed("2", domain::FileId(2))
        .build()
        .unwrap();
    save_release(&conn, None, &release).unwrap();
    conn.execute(
        "UPDATE releases SET hunt = 'hunting', hunting_since = 1 WHERE id = 1",
        [],
    )
    .unwrap();

    let report = health(&conn).unwrap();
    let stuck = report
        .checks
        .iter()
        .find(|check| check.name == "no hunt with nothing missing")
        .unwrap();
    assert!(!stuck.ok, "{:?}", report.checks);
}

#[test]
fn log_excerpt() {
    let dir = temp_dir();
    let log = dir.join("app.log");
    std::fs::write(&log, "one\ntwo\nthree\n").unwrap();

    assert_eq!(log_tail(&log, 2).as_deref(), Some("two\nthree"));
    assert_eq!(
        log_tail(&log, 99).as_deref(),
        Some("one\ntwo\nthree"),
        "asking for more lines than there are gives them all"
    );
    assert_eq!(log_tail(&dir.join("missing.log"), 10), None);
}

#[test]
fn diagnostics_bundle_contents() {
    let conn = store();
    let dir = temp_dir();
    let log = dir.join("app.log");
    let slskd_log = dir.join("slskd.log");
    std::fs::write(&log, "app line one\napp line two\n").unwrap();
    std::fs::write(&slskd_log, "slskd line\n").unwrap();

    let text = bundle(&conn, &dir, &log, &slskd_log).unwrap();

    assert!(
        text.contains("darksoulseek diagnostics"),
        "it says what it is"
    );
    assert!(text.contains("## health: ok"), "the verdict first");
    assert!(text.contains("## releases: 1"), "the release totals");
    assert!(text.contains("## jobs:"), "the job table section");
    assert!(text.contains("app line two"), "the app log tail");
    assert!(text.contains("slskd line"), "the slskd log tail");
    assert!(
        text.contains(&format!("{}", dir.display())),
        "where the data is"
    );
}

#[test]
fn a_bundle_without_log_files_says_so_rather_than_failing() {
    let conn = store();
    let dir = temp_dir();

    let text = bundle(
        &conn,
        &dir,
        &dir.join("gone.log"),
        &dir.join("gone-slskd.log"),
    )
    .unwrap();

    assert!(text.contains("(no log file)"));
    assert!(text.contains("(no slskd log file)"));
    assert!(
        text.contains("## health: ok"),
        "the rest of the bundle is still produced"
    );
}

#[test]
fn the_log_tail_is_bounded() {
    let dir = temp_dir();
    let log = dir.join("long.log");
    let lines: Vec<String> = (0..(LOG_TAIL_LINES * 2))
        .map(|n| format!("line {n}"))
        .collect();
    std::fs::write(&log, lines.join("\n")).unwrap();

    let tail = log_tail(&log, LOG_TAIL_LINES).unwrap();

    assert_eq!(tail.lines().count(), LOG_TAIL_LINES);
    assert!(tail.contains(&format!("line {}", LOG_TAIL_LINES * 2 - 1)));
}
