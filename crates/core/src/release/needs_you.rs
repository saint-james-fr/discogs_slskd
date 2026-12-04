//! Needs you as the store sees it: every release that asks for a person, with the reason. The rules are the
//! domain's (`domain::lanes`); this module only reads the rows they need.

use std::collections::HashSet;

use domain::search::rank_sources;
use domain::{
    FailureReason, Lane, LaneEntry, ReleaseId, TrackHunt, TrackRetry, badge_count, lanes,
};
use rusqlite::Connection;

use super::columns::failure_to_sql;
use super::store::load_releases;
use crate::peers::{read_peer_filters, store_now};
use crate::settings::read_ranking;
use crate::store::StoreError;

/// One release and the lanes it appears in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeedsYouEntry {
    pub release: ReleaseId,
    pub artist: String,
    pub title: String,
    /// Discogs' thumbnail, so a lane row reads like every other release row. The release is already loaded, so
    /// this costs a clone rather than a second read.
    pub thumb_url: Option<String>,
    /// When the release was last searched, so the informational "no match" lane can say how stale it is.
    pub last_searched_at: Option<domain::Timestamp>,
    pub lanes: Vec<LaneEntry>,
}

/// The badge: how many decisions wait. "Not found yet" is left out, as the domain says.
///
/// One field per lane, in the order the rail lists them, so the rail's seven sub-destinations and the page's seven
/// tables come from the same read.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NeedsYouCounts {
    pub cant_file: u32,
    pub contested: u32,
    pub incomplete_album: u32,
    pub out_of_retries: u32,
    pub search_stopped: u32,
    pub under_your_floor: u32,
    pub unverified: u32,
    pub not_found_yet: u32,
    pub badge: u32,
}

/// Every release that asks for a person, cheapest to leave first.
pub fn needs_you(conn: &Connection) -> Result<Vec<NeedsYouEntry>, StoreError> {
    let now = store_now(conn)?;
    let ranking = read_ranking(conn)?;
    let peers = read_peer_filters(conn, now)?;
    // Only releases with a wanted track missing can ask for anything, and each clause below is the necessary half
    // of one lane's test. A release with no source, nothing filed, no spent retry and no failed search cannot be in
    // a lane, so a library's never-hunted backlog never reaches the loader.
    let ids: Vec<ReleaseId> = conn
        .prepare_cached(
            "SELECT id FROM releases r
             WHERE (r.wanted_missing_count > 0 OR r.status = 'failed')
               AND (
                 r.source_count > 0
                 OR r.filed_count > 0
                 OR EXISTS (SELECT 1 FROM transfers t
                            WHERE t.release_id = r.id AND t.state = 'failed' AND t.failure = ?1)
                 OR EXISTS (SELECT 1 FROM tracks t
                            WHERE t.release_id = r.id AND t.wanted AND t.outcome = 'missing'
                              AND ((t.retry_attempts > 0
                                    AND (t.retry_next_try_at IS NULL OR t.retry_attempts >= ?2))
                                OR (t.hunt_next_try_at IS NOT NULL AND t.hunt_misses >= ?3)))
                 OR EXISTS (SELECT 1 FROM jobs j
                            WHERE j.release_id = r.id AND j.slot_group = 'search' AND j.state = 'failed')
               )
             ORDER BY r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id",
        )?
        .query_map(
            rusqlite::params![
                failure_to_sql(FailureReason::LibraryWrite),
                i64::from(TrackRetry::MAX_ATTEMPTS),
                i64::from(TrackHunt::ROUNDS_BEFORE_NEEDS_YOU),
            ],
            |row| Ok(ReleaseId(row.get(0)?)),
        )?
        .collect::<Result<_, _>>()?;

    // One load for the whole list: these are the releases the page shows, and one query each is what made a
    // download burst saturate the read pool.
    let releases = load_releases(conn, &ids)?;
    // A search that could not run leaves a failed job, and that is the only record that says so: the release's
    // `last_search` says nothing about a search that never finished.
    let search_failed: HashSet<ReleaseId> = conn
        .prepare_cached(
            "SELECT DISTINCT release_id FROM jobs
             WHERE release_id IS NOT NULL AND slot_group = 'search' AND state = 'failed'",
        )?
        .query_map([], |row| Ok(ReleaseId(row.get(0)?)))?
        .collect::<Result<_, _>>()?;
    let mut entries = Vec::new();
    for id in ids {
        let Some(release) = releases.get(&id) else {
            continue;
        };
        let ranked = rank_sources(release, ranking, &peers);
        let release_lanes = lanes(release, &ranked, search_failed.contains(&id));
        if release_lanes.is_empty() {
            continue;
        }
        entries.push(NeedsYouEntry {
            release: id,
            artist: release.catalog.artist.clone(),
            title: release.catalog.title.clone(),
            thumb_url: release.catalog.thumb_url.clone(),
            last_searched_at: release.last_search.as_ref().map(|search| search.at),
            lanes: release_lanes,
        });
    }
    Ok(entries)
}

/// The badge counts, from the same entries the page lists.
pub fn counts(entries: &[NeedsYouEntry]) -> NeedsYouCounts {
    let all: Vec<LaneEntry> = entries
        .iter()
        .flat_map(|entry| entry.lanes.iter().cloned())
        .collect();
    let of = |lane: Lane| {
        u32::try_from(all.iter().filter(|entry| entry.lane == lane).count()).unwrap_or(u32::MAX)
    };
    NeedsYouCounts {
        cant_file: of(Lane::CantFile),
        contested: of(Lane::Contested),
        incomplete_album: of(Lane::IncompleteAlbum),
        out_of_retries: of(Lane::OutOfRetries),
        search_stopped: of(Lane::SearchStopped),
        under_your_floor: of(Lane::UnderYourFloor),
        unverified: of(Lane::Unverified),
        not_found_yet: of(Lane::NotFoundYet),
        badge: badge_count(&all),
    }
}
