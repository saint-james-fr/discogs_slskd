use domain::{History, ReleaseId, Rollup, Scope, Timestamp, Track};
use rusqlite::{Connection, OptionalExtension, Row};

use super::columns::scope_from_sql;
use super::store::load_release;
use crate::store::StoreError;

/// One row of the library list: who, what, and the counts its status is derived from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseSummary {
    pub id: ReleaseId,
    pub artist: String,
    pub title: String,
    pub scope: Scope,
    pub rollup: Rollup,
}

/// The release page: the list row plus the tracklist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseDetail {
    pub summary: ReleaseSummary,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryEntry {
    pub at: Timestamp,
    pub entry: History,
}

/// Rollup per release in one `GROUP BY` over indexed track rows. Must agree with `Rollup::of`.
const SUMMARY: &str = "SELECT r.id, r.artist, r.title, r.scope, r.hunt = 'hunting',
         count(t.position),
         coalesce(sum(t.wanted), 0),
         coalesce(sum(t.outcome = 'filed'), 0),
         coalesce(sum(t.wanted AND t.outcome = 'missing'), 0),
         coalesce(sum(t.wanted AND t.needs_you IS NOT NULL), 0),
         (SELECT count(*) FROM transfers x
             WHERE x.release_id = r.id AND x.state IN ('requested', 'queued_at_peer', 'in_progress'))
     FROM releases r LEFT JOIN tracks t ON t.release_id = r.id";

pub fn list_summaries(conn: &Connection) -> Result<Vec<ReleaseSummary>, StoreError> {
    let mut statement = conn.prepare_cached(&format!(
        "{SUMMARY} GROUP BY r.id ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id"
    ))?;
    let mut rows = statement.query([])?;
    let mut summaries = Vec::new();
    while let Some(row) = rows.next()? {
        summaries.push(summary_from_row(row)?);
    }
    Ok(summaries)
}

pub fn get_release(conn: &Connection, id: ReleaseId) -> Result<Option<ReleaseDetail>, StoreError> {
    let mut statement = conn.prepare_cached(&format!("{SUMMARY} WHERE r.id = ?1 GROUP BY r.id"))?;
    let Some(summary) = statement
        .query_row([id.0], |row| Ok(summary_from_row(row)))
        .optional()?
    else {
        return Ok(None);
    };
    let tracks = load_release(conn, id)?
        .map(|release| release.tracks)
        .unwrap_or_default();
    Ok(Some(ReleaseDetail {
        summary: summary?,
        tracks,
    }))
}

/// The release timeline (S6), oldest first.
pub fn history(conn: &Connection, id: ReleaseId) -> Result<Vec<HistoryEntry>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT at, entry FROM release_history WHERE release_id = ?1 ORDER BY at, id",
    )?;
    let mut rows = statement.query([id.0])?;
    let mut entries = Vec::new();
    while let Some(row) = rows.next()? {
        let entry: String = row.get(1)?;
        entries.push(HistoryEntry {
            at: Timestamp(row.get(0)?),
            entry: serde_json::from_str(&entry).map_err(|_| StoreError::Corrupt {
                column: "release_history.entry",
                value: entry,
            })?,
        });
    }
    Ok(entries)
}

fn summary_from_row(row: &Row<'_>) -> Result<ReleaseSummary, StoreError> {
    let count = |index: usize| -> Result<u32, StoreError> {
        let n: i64 = row.get(index)?;
        Ok(u32::try_from(n).unwrap_or(u32::MAX))
    };
    Ok(ReleaseSummary {
        id: ReleaseId(row.get(0)?),
        artist: row.get(1)?,
        title: row.get(2)?,
        scope: scope_from_sql(&row.get::<_, String>(3)?)?,
        rollup: Rollup {
            hunting: row.get(4)?,
            tracks: count(5)?,
            wanted: count(6)?,
            filed: count(7)?,
            wanted_missing: count(8)?,
            needs_you: count(9)?,
            active_transfers: count(10)?,
        },
    })
}
