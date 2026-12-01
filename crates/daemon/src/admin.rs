//! The one-shot commands: read a store the daemon owns, without becoming a second runtime.
//!
//! They never migrate and never write: a stopped daemon's store is opened read-only, so a status asked of the wrong
//! version fails instead of upgrading it behind the daemon's back.

use std::fmt::Write as _;
use std::path::Path;

use anyhow::Context as _;
use dss_core::doctor::health;
use dss_core::stats::statistics;
use dss_core::store::open_read_only;

/// Where the releases are, in the words the Statistics page uses.
pub(crate) fn status(data_dir: &Path) -> anyhow::Result<String> {
    let conn = open_read_only(&data_dir.join("app.db"))
        .with_context(|| format!("reading the store in {}", data_dir.display()))?;
    let stats = statistics(&conn)?;
    let accounting = &stats.accounting;
    let filed: u32 = stats.quality.iter().map(|row| row.files).sum();
    let mut out = String::new();
    let _ = writeln!(
        out,
        "{} releases · {} in library · {} tracks filed · {} searched",
        accounting.total, accounting.in_library, filed, stats.searched
    );
    let _ = writeln!(out, "  never hunted {:>6}", accounting.not_hunted);
    let _ = writeln!(out, "  no match     {:>6}", accounting.searched_no_match);
    let _ = writeln!(out, "  waiting      {:>6}", accounting.waiting_on_you);
    let _ = writeln!(out, "  working      {:>6}", accounting.working);
    Ok(out)
}

/// The doctor's checks, and whether they all pass. A failing check makes the command exit non-zero, so a script can
/// ask the same question a person asks.
pub(crate) fn doctor(data_dir: &Path) -> anyhow::Result<(String, bool)> {
    let conn = open_read_only(&data_dir.join("app.db"))
        .with_context(|| format!("reading the store in {}", data_dir.display()))?;
    let report = health(&conn)?;
    let mut out = String::new();
    for check in &report.checks {
        let mark = if check.ok { "[ok]" } else { "[!!]" };
        let _ = writeln!(out, "{mark} {}: {}", check.name, check.detail);
    }
    let failing = report.checks.iter().filter(|check| !check.ok).count();
    let _ = writeln!(out, "\n{} checks, {failing} failing", report.checks.len());
    Ok((out, report.ok()))
}
