//! Needs you as the store sees it: every release that asks for a person, with the reason. The rules are the
//! domain's (`domain::lanes`); this module only reads the rows they need.

use domain::search::rank_sources;
use domain::{Lane, LaneEntry, ReleaseId, badge_count, lanes};
use rusqlite::Connection;

use super::store::load_release;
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
    // Only releases with a wanted track missing can ask for anything, which keeps this off the whole library.
    let ids: Vec<ReleaseId> = conn
        .prepare_cached(
            "SELECT id FROM releases WHERE wanted_missing_count > 0 OR status = 'failed'
             ORDER BY artist COLLATE NOCASE, title COLLATE NOCASE, id",
        )?
        .query_map([], |row| Ok(ReleaseId(row.get(0)?)))?
        .collect::<Result<_, _>>()?;

    let mut entries = Vec::new();
    for id in ids {
        let Some(release) = load_release(conn, id)? else {
            continue;
        };
        let ranked = rank_sources(&release, ranking, &peers);
        // A search that could not run leaves a failed job, and that is the only record that says so: the release's
        // `last_search` says nothing about a search that never finished.
        let search_failed = conn
            .prepare_cached(
                "SELECT 1 FROM jobs WHERE release_id = ?1 AND slot_group = 'search' AND state = 'failed' LIMIT 1",
            )?
            .exists([id.0])?;
        let release_lanes = lanes(&release, &ranked, search_failed);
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
