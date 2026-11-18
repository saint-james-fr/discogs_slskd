//! The ⌘K palette's results (P7): releases and tracks found by the same words, ranked together. One query, so the
//! overlay never merges two lists and guesses at ranking.

use domain::{ReleaseId, ReleaseStatus};
use rusqlite::Connection;

use super::columns::status_from_sql;
use crate::store::StoreError;

/// What a palette row is: a release, or one track of one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Hit {
    Release {
        release: ReleaseId,
        artist: String,
        title: String,
        status: ReleaseStatus,
    },
    Track {
        release: ReleaseId,
        artist: String,
        title: String,
        position: String,
        track: String,
    },
}

/// Releases and tracks matching `text`, best first. Empty text gives nothing: the palette opens on its commands,
/// not on the whole library.
pub fn palette(conn: &Connection, text: &str, limit: u32) -> Result<Vec<Hit>, StoreError> {
    let Some(match_text) = super::list::fts_query(text) else {
        return Ok(Vec::new());
    };
    let limit = i64::from(limit);
    let mut statement = conn.prepare_cached(
        "SELECT * FROM (
             SELECT 0 AS kind, r.id, r.artist, r.title, r.status, NULL AS position, NULL AS track
             FROM releases_fts f JOIN releases r ON r.id = f.rowid
             WHERE releases_fts MATCH ?1
             UNION ALL
             SELECT 1 AS kind, r.id, r.artist, r.title, r.status, t.position, t.title
             FROM tracks t JOIN releases r ON r.id = t.release_id
             WHERE t.title LIKE '%' || ?2 || '%' COLLATE NOCASE
         )
         ORDER BY kind, artist COLLATE NOCASE, title COLLATE NOCASE, position
         LIMIT ?3",
    )?;
    // The track half is a plain substring match: FTS covers release names, and a track title is short enough that a
    // scan of `tracks` is cheaper than a second index to keep in step.
    let words = text.trim();
    let rows = statement
        .query_map(rusqlite::params![match_text, words, limit], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                ReleaseId(row.get(1)?),
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;

    rows.into_iter()
        .map(|(kind, release, artist, title, status, position, track)| {
            Ok(match kind {
                0 => Hit::Release {
                    release,
                    artist,
                    title,
                    status: status_from_sql(&status)?,
                },
                _ => Hit::Track {
                    release,
                    artist,
                    title,
                    position: position.unwrap_or_default(),
                    track: track.unwrap_or_default(),
                },
            })
        })
        .collect()
}
