use domain::{Catalog, DiscogsId, History, ReleaseId, Rollup, Scope, Timestamp, Track};
use rusqlite::{Connection, Row};

use super::columns::{from_i64, scope_from_sql};
use super::store::load_release;
use crate::store::StoreError;

/// One row of the library list: who, what, and the counts its status is derived from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseSummary {
    pub id: ReleaseId,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub thumb_url: Option<String>,
    pub scope: Scope,
    pub rollup: Rollup,
}

/// The release page: the list row, the whole catalog entry and the tracklist.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReleaseDetail {
    pub summary: ReleaseSummary,
    pub catalog: Catalog,
    pub discogs: Option<DiscogsId>,
    pub added_at: Option<Timestamp>,
    pub tracks: Vec<Track>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryEntry {
    pub at: Timestamp,
    pub entry: History,
}

/// What `summary_from_row` reads, from `releases r`. The rollup is the stored one, written with every save.
pub(super) const SUMMARY_COLUMNS: &str = "r.id, r.artist, r.title, r.scope, r.hunt = 'hunting', \
     r.track_count, r.wanted_count, r.filed_count, r.wanted_missing_count, r.active_transfer_count, \
     r.year, r.thumb_url";

/// Every release, artist order. Tests only; the app pages through `list_releases`.
#[cfg(feature = "testing")]
pub fn list_summaries(conn: &Connection) -> Result<Vec<ReleaseSummary>, StoreError> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT {SUMMARY_COLUMNS} FROM releases r
         ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id"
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
            artist: release.catalog.artist.clone(),
            title: release.catalog.title.clone(),
            year: release.catalog.year,
            thumb_url: release.catalog.thumb_url.clone(),
            scope: release.scope,
        },
        catalog: release.catalog,
        discogs: release.discogs,
        added_at: release.added_at,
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

pub(super) fn summary_from_row(row: &Row<'_>) -> Result<ReleaseSummary, StoreError> {
    Ok(ReleaseSummary {
        id: ReleaseId(row.get(0)?),
        artist: row.get(1)?,
        title: row.get(2)?,
        year: row.get(10)?,
        thumb_url: row.get(11)?,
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
