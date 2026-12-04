//! Sources, the last search and the query memory: what searches leave on a release. Sources change as a whole
//! (a release search replaces them, a track search adds some), so a change rewrites them all.

use std::collections::HashMap;

use domain::{
    FoundBy, LastSearch, PeerName, Position, QueryMemory, Release, ReleaseId, Source, SourceFile,
    Timestamp,
};
use rusqlite::{Connection, OptionalExtension, Row, named_params};

use super::columns::{from_i64, to_i64};
use crate::store::StoreError;

pub(super) fn save_search_state(
    conn: &Connection,
    before: Option<&Release>,
    after: &Release,
) -> Result<(), StoreError> {
    if before.is_none_or(|old| {
        old.last_search != after.last_search || old.query_memory != after.query_memory
    }) {
        let search = after.last_search.as_ref();
        conn.execute(
            "UPDATE releases SET query_memory = :query_memory, last_search_at = :at, last_search_query = :query,
                 last_search_found = :found
             WHERE id = :id",
            named_params! {
                ":query_memory": memory_to_sql(after.query_memory.as_ref())?,
                ":at": search.map(|search| search.at.0),
                ":query": search.map(|search| &search.query),
                ":found": search.map(|search| search.found),
                ":id": after.id.0,
            },
        )?;
    }
    if before.is_none_or(|old| old.sources != after.sources) {
        conn.prepare_cached("DELETE FROM sources WHERE release_id = ?1")?
            .execute([after.id.0])?;
        for (ordinal, source) in after.sources.iter().enumerate() {
            insert_source(conn, after.id, ordinal, source)?;
        }
    }
    Ok(())
}

pub(super) fn memory_to_sql(memory: Option<&QueryMemory>) -> Result<Option<String>, StoreError> {
    Ok(memory.map(serde_json::to_string).transpose()?)
}

pub(super) fn memory_from_sql(
    json: Option<String>,
    column: &'static str,
) -> Result<Option<QueryMemory>, StoreError> {
    json.map(|json| {
        serde_json::from_str(&json).map_err(|error| StoreError::Corrupt {
            column,
            value: format!("{json} ({error})"),
        })
    })
    .transpose()
}

#[derive(Default)]
pub(super) struct SearchState {
    pub(super) last_search: Option<LastSearch>,
    pub(super) query_memory: Option<QueryMemory>,
}

pub(super) fn load_search_state(
    conn: &Connection,
    release: ReleaseId,
) -> Result<SearchState, StoreError> {
    let row = conn
        .query_row(
            "SELECT query_memory, last_search_at, last_search_query, last_search_found FROM releases WHERE id = ?1",
            [release.0],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<i64>>(3)?,
                ))
            },
        )
        .optional()?;
    let Some((memory, at, query, found)) = row else {
        return Ok(SearchState::default());
    };
    search_state_from_columns(memory, at, query, found)
}

/// The search state of many releases, one query. The columns are the same ones `load_search_state` reads.
pub(super) fn load_search_states(
    conn: &Connection,
    releases: &[ReleaseId],
) -> Result<HashMap<ReleaseId, SearchState>, StoreError> {
    let mut states = HashMap::with_capacity(releases.len());
    if releases.is_empty() {
        return Ok(states);
    }
    let placeholders = crate::store::sql_placeholders(releases.len());
    let mut statement = conn.prepare(&format!(
        "SELECT id, query_memory, last_search_at, last_search_query, last_search_found
         FROM releases WHERE id IN ({placeholders})"
    ))?;
    let mut rows = statement.query(rusqlite::params_from_iter(releases.iter().map(|id| id.0)))?;
    while let Some(row) = rows.next()? {
        states.insert(
            ReleaseId(row.get(0)?),
            search_state_from_columns(row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?)?,
        );
    }
    Ok(states)
}

fn search_state_from_columns(
    memory: Option<String>,
    at: Option<i64>,
    query: Option<String>,
    found: Option<i64>,
) -> Result<SearchState, StoreError> {
    let last_search = match (at, query, found) {
        (Some(at), Some(query), Some(found)) => Some(LastSearch {
            at: Timestamp(at),
            query,
            found: from_i64(found, "releases.last_search_found")?,
        }),
        (None, None, None) => None,
        (at, query, found) => {
            return Err(StoreError::Corrupt {
                column: "releases.last_search_*",
                value: format!("{at:?}, {query:?}, {found:?}"),
            });
        }
    };
    Ok(SearchState {
        last_search,
        query_memory: memory_from_sql(memory, "releases.query_memory")?,
    })
}

fn insert_source(
    conn: &Connection,
    release: ReleaseId,
    ordinal: usize,
    source: &Source,
) -> Result<(), StoreError> {
    let (found_by, found_for) = match &source.found_by {
        FoundBy::ReleaseSearch => ("release_search", None),
        FoundBy::TrackSearch(position) => ("track_search", Some(&position.0)),
    };
    let id: i64 = conn
        .prepare_cached(
            "INSERT INTO sources (release_id, ordinal, peer, directory, free_slot, upload_speed, queue_length,
                 match_score, found_by, found_for, rejected_at)
             VALUES (:release_id, :ordinal, :peer, :directory, :free_slot, :upload_speed, :queue_length,
                 :match_score, :found_by, :found_for, :rejected_at)
             RETURNING id",
        )?
        .query_row(
            named_params! {
                ":release_id": release.0,
                ":ordinal": to_i64(ordinal, "sources.ordinal")?,
                ":peer": source.peer.0,
                ":directory": source.directory,
                ":free_slot": source.free_slot,
                ":upload_speed": to_i64(source.upload_speed, "sources.upload_speed")?,
                ":queue_length": source.queue_length,
                ":match_score": source.match_score,
                ":found_by": found_by,
                ":found_for": found_for,
                ":rejected_at": source.rejected_at.map(|at| at.0),
            },
            |row| row.get(0),
        )?;
    let mut insert = conn.prepare_cached(
        "INSERT INTO source_files (source_id, ordinal, path, size, extension, bit_rate, bit_depth, sample_rate,
             length_secs)
         VALUES (:source_id, :ordinal, :path, :size, :extension, :bit_rate, :bit_depth, :sample_rate, :length_secs)",
    )?;
    for (ordinal, file) in source.files.iter().enumerate() {
        insert.execute(named_params! {
            ":source_id": id,
            ":ordinal": to_i64(ordinal, "source_files.ordinal")?,
            ":path": file.path,
            ":size": to_i64(file.size, "source_files.size")?,
            ":extension": file.extension,
            ":bit_rate": file.bit_rate,
            ":bit_depth": file.bit_depth,
            ":sample_rate": file.sample_rate,
            ":length_secs": file.length_secs,
        })?;
    }
    Ok(())
}

pub(super) fn load_sources(
    conn: &Connection,
    release: ReleaseId,
) -> Result<Vec<Source>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT s.id, s.peer, s.directory, s.free_slot, s.upload_speed, s.queue_length, s.match_score, s.found_by,
             s.found_for, s.rejected_at, f.path, f.size, f.extension, f.bit_rate, f.bit_depth, f.sample_rate, f.length_secs
         FROM sources s LEFT JOIN source_files f ON f.source_id = s.id
         WHERE s.release_id = ?1 ORDER BY s.ordinal, f.ordinal",
    )?;
    let mut rows = statement.query([release.0])?;
    let mut sources: Vec<Source> = Vec::new();
    let mut current = None;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        if current != Some(id) {
            current = Some(id);
            sources.push(source_from_row(row)?);
        }
        if let (Some(source), Some(path)) = (sources.last_mut(), row.get::<_, Option<String>>(10)?)
        {
            source.files.push(SourceFile {
                path,
                size: from_i64(row.get(11)?, "source_files.size")?,
                extension: row.get(12)?,
                bit_rate: row.get(13)?,
                bit_depth: row.get(14)?,
                sample_rate: row.get(15)?,
                length_secs: row.get(16)?,
            });
        }
    }
    Ok(sources)
}

/// Every release's sources, one query. `load_sources` for a screen that shows or ranks many releases.
pub(super) fn load_sources_for(
    conn: &Connection,
    releases: &[ReleaseId],
) -> Result<HashMap<ReleaseId, Vec<Source>>, StoreError> {
    let mut by_release: HashMap<ReleaseId, Vec<Source>> = HashMap::with_capacity(releases.len());
    if releases.is_empty() {
        return Ok(by_release);
    }
    let placeholders = crate::store::sql_placeholders(releases.len());
    let mut statement = conn.prepare(&format!(
        "SELECT s.id, s.peer, s.directory, s.free_slot, s.upload_speed, s.queue_length, s.match_score, s.found_by,
             s.found_for, s.rejected_at, f.path, f.size, f.extension, f.bit_rate, f.bit_depth, f.sample_rate,
             f.length_secs, s.release_id
         FROM sources s LEFT JOIN source_files f ON f.source_id = s.id
         WHERE s.release_id IN ({placeholders}) ORDER BY s.release_id, s.ordinal, f.ordinal"
    ))?;
    let mut rows = statement.query(rusqlite::params_from_iter(releases.iter().map(|id| id.0)))?;
    let mut current: Option<(ReleaseId, i64)> = None;
    while let Some(row) = rows.next()? {
        let release = ReleaseId(row.get(17)?);
        let id: i64 = row.get(0)?;
        if current != Some((release, id)) {
            current = Some((release, id));
            by_release
                .entry(release)
                .or_default()
                .push(source_from_row(row)?);
        }
        if let (Some(source), Some(path)) = (
            by_release
                .get_mut(&release)
                .and_then(|sources| sources.last_mut()),
            row.get::<_, Option<String>>(10)?,
        ) {
            source.files.push(SourceFile {
                path,
                size: from_i64(row.get(11)?, "source_files.size")?,
                extension: row.get(12)?,
                bit_rate: row.get(13)?,
                bit_depth: row.get(14)?,
                sample_rate: row.get(15)?,
                length_secs: row.get(16)?,
            });
        }
    }
    Ok(by_release)
}

fn source_from_row(row: &Row<'_>) -> Result<Source, StoreError> {
    let found_by: String = row.get(7)?;
    let found_by = match (found_by.as_str(), row.get::<_, Option<String>>(8)?) {
        ("release_search", None) => FoundBy::ReleaseSearch,
        ("track_search", Some(position)) => FoundBy::TrackSearch(Position(position)),
        (other, position) => {
            return Err(StoreError::Corrupt {
                column: "sources.found_by, sources.found_for",
                value: format!("{other}, {position:?}"),
            });
        }
    };
    Ok(Source {
        peer: PeerName(row.get(1)?),
        directory: row.get(2)?,
        files: Vec::new(),
        free_slot: row.get(3)?,
        upload_speed: from_i64(row.get(4)?, "sources.upload_speed")?,
        queue_length: row.get(5)?,
        match_score: row.get(6)?,
        found_by,
        rejected_at: match row.get::<_, Option<i64>>(9)? {
            None => None,
            Some(at) => Some(Timestamp(from_i64(at, "sources.rejected_at")?)),
        },
    })
}
