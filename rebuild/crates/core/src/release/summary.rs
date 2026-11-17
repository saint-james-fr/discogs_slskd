use domain::{ReleaseId, Rollup, Scope};
use rusqlite::{Connection, Row};

use super::columns::scope_from_sql;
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

/// Every release with its rollup, in one `GROUP BY` over indexed track rows. Must agree with `Rollup::of`.
pub fn list_summaries(conn: &Connection) -> Result<Vec<ReleaseSummary>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT r.id, r.artist, r.title, r.scope, r.hunt = 'hunting',
             count(t.position),
             coalesce(sum(t.wanted), 0),
             coalesce(sum(t.outcome = 'filed'), 0),
             coalesce(sum(t.wanted AND t.outcome = 'missing'), 0),
             coalesce(sum(t.wanted AND t.needs_you IS NOT NULL), 0),
             (SELECT count(*) FROM transfers x
                 WHERE x.release_id = r.id AND x.state IN ('requested', 'queued_at_peer', 'in_progress'))
         FROM releases r LEFT JOIN tracks t ON t.release_id = r.id
         GROUP BY r.id
         ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id",
    )?;
    let mut rows = statement.query([])?;
    let mut summaries = Vec::new();
    while let Some(row) = rows.next()? {
        summaries.push(summary_from_row(row)?);
    }
    Ok(summaries)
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
