//! S6's stored form: after 90 days, a run of same-kind attempts becomes one row, so a release's timeline stays
//! readable and bounded. The rule is the domain's (`domain::timeline`); this module only rewrites rows.

use domain::timeline::{FULL_DETAIL_MS, Summary, TimelineRow, timeline};
use domain::{History, ReleaseId, Timestamp};
use rusqlite::{Connection, params};

use crate::store::StoreError;

/// What one compaction pass did, for the caller to log or count.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Compacted {
    /// Rows removed because a summary stands in for them.
    pub removed: u32,
    /// Summary rows written.
    pub summaries: u32,
}

/// Compacts one release's timeline as of `now`. Idempotent: a timeline already compacted produces no summaries.
pub fn compact_release(
    conn: &Connection,
    release: ReleaseId,
    now: Timestamp,
) -> Result<Compacted, StoreError> {
    let entries = load(conn, release)?;
    let mut result = Compacted::default();
    // Only old runs are rewritten; recent entries and state changes are already stored as they should be.
    for row in timeline(&entries, now) {
        let TimelineRow::Compacted { latest_at, summary } = row else {
            continue;
        };
        let removed = remove_run(conn, release, &summary, now)?;
        if removed > 0 {
            result.removed = result.removed.saturating_add(removed);
            insert_summary(conn, release, latest_at, &summary)?;
            result.summaries = result.summaries.saturating_add(1);
        }
    }
    Ok(result)
}

/// Every release with timeline rows older than the detail window, so a job can compact only what needs it.
pub fn releases_with_old_entries(
    conn: &Connection,
    now: Timestamp,
    limit: u32,
) -> Result<Vec<ReleaseId>, StoreError> {
    let cutoff = Timestamp(now.0.saturating_sub(FULL_DETAIL_MS));
    let mut statement = conn.prepare_cached(
        "SELECT DISTINCT release_id FROM release_history WHERE at < ?1 ORDER BY release_id LIMIT ?2",
    )?;
    let ids = statement
        .query_map(params![cutoff.0, i64::from(limit)], |row| {
            Ok(ReleaseId(row.get(0)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

fn load(conn: &Connection, release: ReleaseId) -> Result<Vec<(Timestamp, History)>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT at, entry, id FROM release_history WHERE release_id = ?1 ORDER BY at, id",
    )?;
    let rows = statement
        .query_map([release.0], |row| {
            let text: String = row.get(1)?;
            Ok((row.get::<_, i64>(0)?, text, row.get::<_, i64>(2)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut entries = Vec::new();
    for (at, text, _id) in rows {
        let entry: History = serde_json::from_str(&text).map_err(|error| StoreError::Corrupt {
            column: "release_history.entry",
            value: format!("{text} ({error})"),
        })?;
        entries.push((Timestamp(at), entry));
    }
    Ok(entries)
}

/// Removes the attempt rows a summary stands for: same kind, older than the window. Returns how many went.
fn remove_run(
    conn: &Connection,
    release: ReleaseId,
    summary: &Summary,
    now: Timestamp,
) -> Result<u32, StoreError> {
    let cutoff = now.0.saturating_sub(FULL_DETAIL_MS);
    // The run is one kind's attempts inside the release's old entries; the summary row itself is not an attempt row
    // and is written after this, so it can never be removed by its own pass.
    let mut statement = conn.prepare_cached(
        "SELECT id, entry FROM release_history WHERE release_id = ?1 AND at < ?2",
    )?;
    let old: Vec<(i64, String)> = statement
        .query_map(params![release.0, cutoff], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<Result<_, _>>()?;
    let mut ids = Vec::new();
    for (id, text) in old {
        let Ok(entry) = serde_json::from_str::<History>(&text) else {
            continue;
        };
        if domain::timeline::AttemptKind::of_public(&entry) == summary.kind {
            ids.push(id);
        }
    }
    let mut removed = 0_u32;
    for id in ids {
        removed = removed.saturating_add(
            u32::try_from(conn.execute("DELETE FROM release_history WHERE id = ?1", [id])?)
                .unwrap_or(u32::MAX),
        );
    }
    Ok(removed)
}

/// The summary row keeps the run's latest instant and its own words, and says how many it stands for.
fn insert_summary(
    conn: &Connection,
    release: ReleaseId,
    latest_at: Timestamp,
    summary: &Summary,
) -> Result<(), StoreError> {
    let entry = History::Compacted {
        attempts: summary.count,
        line: summary.line.clone(),
    };
    conn.execute(
        "INSERT INTO release_history (release_id, at, entry) VALUES (?1, ?2, ?3)",
        params![release.0, latest_at.0, serde_json::to_string(&entry)?],
    )?;
    Ok(())
}
