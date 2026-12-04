//! Needs you as the store sees it: every release that asks for a person, with the reason. The rules are the
//! domain's (`domain::lanes`); this module only reads the rows they need.

use std::collections::HashSet;

use domain::PeerFilters;
use domain::search::{RankRules, rank_sources};
use domain::{
    FailureReason, Lane, LaneEntry, ReleaseId, TrackHunt, TrackRetry, badge_count, lanes,
};
use rusqlite::Connection;

use super::columns::failure_to_sql;
use super::store::{LOAD_BATCH, load_releases_batch};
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
    // of one lane's test. Every clause reads the tables, never a stored rollup: a store the doctor wants repaired
    // must not silently hide a lane. A release with no source, nothing filed, no spent retry and no failed search
    // cannot be in a lane, so a library's never-hunted backlog never reaches the loader.
    let ids: Vec<ReleaseId> = conn
        .prepare_cached(
            "SELECT id FROM releases r
             WHERE EXISTS (SELECT 1 FROM tracks t
                           WHERE t.release_id = r.id AND t.wanted AND t.outcome = 'missing')
               AND (
                 EXISTS (SELECT 1 FROM sources s WHERE s.release_id = r.id)
                 OR EXISTS (SELECT 1 FROM tracks t
                            WHERE t.release_id = r.id AND t.outcome = 'filed')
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

    let search_failed = failed_searches(conn)?;
    entries_for(conn, &ids, ranking, &peers, &search_failed)
}

/// The loader behind both the full scan and an incremental refresh: one query per table per batch, never one per
/// release. The ids' order is the page's when they come from the full scan's `ORDER BY`; an incremental refresh
/// sorts the merged answer afterwards instead.
fn entries_for(
    conn: &Connection,
    ids: &[ReleaseId],
    ranking: RankRules,
    peers: &PeerFilters,
    search_failed: &HashSet<ReleaseId>,
) -> Result<Vec<NeedsYouEntry>, StoreError> {
    let mut entries = Vec::new();
    for batch in ids.chunks(LOAD_BATCH) {
        let releases = load_releases_batch(conn, batch)?;
        for id in batch {
            let Some(release) = releases.get(id) else {
                continue;
            };
            let ranked = rank_sources(release, ranking, peers);
            let release_lanes = lanes(release, &ranked, search_failed.contains(id));
            if release_lanes.is_empty() {
                continue;
            }
            entries.push(NeedsYouEntry {
                release: *id,
                artist: release.catalog.artist.clone(),
                title: release.catalog.title.clone(),
                thumb_url: release.catalog.thumb_url.clone(),
                last_searched_at: release.last_search.as_ref().map(|search| search.at),
                lanes: release_lanes,
            });
        }
    }
    Ok(entries)
}

/// The releases whose last search left a failed job: the one fact a release cannot carry, and the only record that a
/// search that never finished leaves. `last_search` means the search ran, which is information, not a stopped one.
fn failed_searches(conn: &Connection) -> Result<HashSet<ReleaseId>, StoreError> {
    Ok(conn
        .prepare_cached(
            "SELECT DISTINCT release_id FROM jobs
             WHERE release_id IS NOT NULL AND slot_group = 'search' AND state = 'failed'",
        )?
        .query_map([], |row| Ok(ReleaseId(row.get(0)?)))?
        .collect::<Result<_, _>>()?)
}

/// One computed Needs you view: the badge and the entries, from the same scan. The app caches this for a moment so
/// that every release notice does not recompute a library-sized answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    pub entries: Vec<NeedsYouEntry>,
    pub badge: u32,
}

/// Recomputes only the releases the app says changed, and merges them into `previous`.
///
/// The snapshot is refreshed every two seconds; loading and ranking the whole library each time is exactly the cost
/// the cache exists to keep off the request path, and it does not shrink for a 10k+ library. Every commit and job
/// change marks its release, so an untouched entry is reused as it is. `full` (or no previous snapshot) rescans
/// everything, which also bounds how long a change nothing announces — a peer's non-sharer memory expiring — can
/// stay unseen.
pub(crate) fn update(
    conn: &Connection,
    previous: Option<&Snapshot>,
    dirty: &HashSet<ReleaseId>,
    full: bool,
) -> Result<Snapshot, StoreError> {
    let Some(previous) = previous.filter(|_| !full) else {
        return snapshot(conn);
    };
    if dirty.is_empty() {
        return Ok(previous.clone());
    }
    let now = store_now(conn)?;
    let ranking = read_ranking(conn)?;
    let peers = read_peer_filters(conn, now)?;
    let mut entries: Vec<NeedsYouEntry> = previous
        .entries
        .iter()
        .filter(|entry| !dirty.contains(&entry.release))
        .cloned()
        .collect();
    let mut dirty: Vec<ReleaseId> = dirty.iter().copied().collect();
    dirty.sort_unstable_by_key(|release| release.0);
    let search_failed = failed_searches(conn)?;
    entries.extend(entries_for(conn, &dirty, ranking, &peers, &search_failed)?);
    // The full scan's SQL orders by `artist COLLATE NOCASE, title COLLATE NOCASE, id`; NOCASE folds ASCII only,
    // which is what `to_ascii_lowercase` does too.
    entries.sort_by_cached_key(|entry| {
        (
            entry.artist.to_ascii_lowercase(),
            entry.title.to_ascii_lowercase(),
            entry.release.0,
        )
    });
    let badge = counts(&entries).badge;
    Ok(Snapshot { entries, badge })
}

/// The entries and the badge in one scan. `needs_you` plus `counts`, for the cache.
pub fn snapshot(conn: &Connection) -> Result<Snapshot, StoreError> {
    let entries = needs_you(conn)?;
    let badge = counts(&entries).badge;
    Ok(Snapshot { entries, badge })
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

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use domain::{FileId, ReleaseBuilder, ReleaseId};
    use rusqlite::Connection;

    use super::*;
    use crate::release::store::load_release;
    use crate::store::open_in_memory;

    fn save(conn: &mut Connection, release: &domain::Release) {
        let before = load_release(conn, release.id).unwrap();
        let tx = conn.transaction().unwrap();
        super::super::store::save_release(&tx, before.as_ref(), release).unwrap();
        tx.commit().unwrap();
    }

    /// One of two tracks filed: an incomplete album, so the release is in a lane.
    fn partly_filed(id: i64) -> domain::Release {
        ReleaseBuilder::new(ReleaseId(id))
            .tracks(&["A1", "A2"])
            .filed("A1", FileId(1))
            .build()
            .unwrap()
    }

    fn whole(id: i64) -> domain::Release {
        ReleaseBuilder::new(ReleaseId(id))
            .tracks(&["A1", "A2"])
            .filed("A1", FileId(1))
            .filed("A2", FileId(2))
            .build()
            .unwrap()
    }

    #[test]
    fn an_incremental_refresh_recomputes_only_the_dirty_releases() {
        let mut conn = open_in_memory().unwrap();
        save(&mut conn, &partly_filed(1));
        save(&mut conn, &partly_filed(2));
        let previous = snapshot(&conn).unwrap();
        assert_eq!(previous.entries.len(), 2);
        assert_eq!(previous.badge, 2);

        // Release 2 becomes whole; release 1 is untouched.
        save(&mut conn, &whole(2));

        // Only release 1 was named, so release 2's entry is carried over rather than reloaded: a stale answer is
        // exactly what proves the scan did not walk the library.
        let stale = update(
            &conn,
            Some(&previous),
            &HashSet::from([ReleaseId(1)]),
            false,
        )
        .unwrap();
        assert!(
            stale
                .entries
                .iter()
                .any(|entry| entry.release == ReleaseId(2))
        );

        // Naming release 2 drops it, and the full scan agrees with the merged one.
        let merged = update(
            &conn,
            Some(&previous),
            &HashSet::from([ReleaseId(2)]),
            false,
        )
        .unwrap();
        assert!(
            !merged
                .entries
                .iter()
                .any(|entry| entry.release == ReleaseId(2))
        );
        assert_eq!(merged.badge, 1);
        assert_eq!(snapshot(&conn).unwrap().entries.len(), 1);
    }

    #[test]
    fn a_full_refresh_rescans_the_store() {
        let mut conn = open_in_memory().unwrap();
        save(&mut conn, &partly_filed(1));
        let previous = snapshot(&conn).unwrap();
        save(&mut conn, &whole(1));

        // Nothing announced the change, so the incremental path keeps its old answer…
        let incremental = update(&conn, Some(&previous), &HashSet::new(), false).unwrap();
        assert_eq!(incremental.entries.len(), 1);

        // …and the periodic full scan is what bounds that staleness.
        let full = update(&conn, Some(&previous), &HashSet::new(), true).unwrap();
        assert!(
            full.entries.is_empty(),
            "the full scan sees the whole store"
        );
    }
}
