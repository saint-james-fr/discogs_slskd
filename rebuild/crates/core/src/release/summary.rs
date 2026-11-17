use domain::{History, ReleaseId, Rollup, Scope, Timestamp, Track};
use rusqlite::{Connection, Row};

use super::columns::{ACTIVE_TRANSFER_STATES, from_i64, scope_from_sql};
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

/// Every release with its rollup, in one `GROUP BY` over indexed track rows. Must agree with `Rollup::of`.
pub fn list_summaries(conn: &Connection) -> Result<Vec<ReleaseSummary>, StoreError> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT r.id, r.artist, r.title, r.scope, r.hunt = 'hunting',
             count(t.position),
             coalesce(sum(t.wanted), 0),
             coalesce(sum(t.outcome = 'filed'), 0),
             coalesce(sum(t.wanted AND t.outcome = 'missing'), 0),
             (SELECT count(*) FROM transfers x
                 WHERE x.release_id = r.id AND x.state IN {ACTIVE_TRANSFER_STATES})
         FROM releases r LEFT JOIN tracks t ON t.release_id = r.id
         GROUP BY r.id ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id"
    ))?;
    let mut rows = statement.query([])?;
    let mut summaries = Vec::new();
    while let Some(row) = rows.next()? {
        summaries.push(summary_from_row(row)?);
    }
    Ok(summaries)
}

/// One release, from one consistent load: the rollup is computed from the same tracks it returns.
pub fn get_release(conn: &Connection, id: ReleaseId) -> Result<Option<ReleaseDetail>, StoreError> {
    Ok(load_release(conn, id)?.map(|release| ReleaseDetail {
        summary: ReleaseSummary {
            id: release.id,
            rollup: Rollup::of(&release),
            artist: release.catalog.artist,
            title: release.catalog.title,
            scope: release.scope,
        },
        tracks: release.tracks,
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
        let decoded = serde_json::from_str(&entry).map_err(|error| StoreError::Corrupt {
            column: "release_history.entry",
            value: format!("{entry} ({error})"),
        })?;
        entries.push(HistoryEntry {
            at: Timestamp(row.get(0)?),
            entry: decoded,
        });
    }
    Ok(entries)
}

fn summary_from_row(row: &Row<'_>) -> Result<ReleaseSummary, StoreError> {
    Ok(ReleaseSummary {
        id: ReleaseId(row.get(0)?),
        artist: row.get(1)?,
        title: row.get(2)?,
        scope: scope_from_sql(&row.get::<_, String>(3)?)?,
        rollup: Rollup {
            hunting: row.get(4)?,
            tracks: from_i64(row.get(5)?, "rollup.tracks")?,
            wanted: from_i64(row.get(6)?, "rollup.wanted")?,
            filed: from_i64(row.get(7)?, "rollup.filed")?,
            wanted_missing: from_i64(row.get(8)?, "rollup.wanted_missing")?,
            active_transfers: from_i64(row.get(9)?, "rollup.active_transfers")?,
        },
    })
}
