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
    pub lanes: Vec<LaneEntry>,
}

/// The badge: how many decisions wait. "Not found yet" is left out, as the domain says.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct NeedsYouCounts {
    pub cant_file: u32,
    pub under_your_floor: u32,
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
        let release_lanes = lanes(&release, &ranked);
        if release_lanes.is_empty() {
            continue;
        }
        entries.push(NeedsYouEntry {
            release: id,
            artist: release.catalog.artist.clone(),
            title: release.catalog.title.clone(),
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
        under_your_floor: of(Lane::UnderYourFloor),
        not_found_yet: of(Lane::NotFoundYet),
        badge: badge_count(&all),
    }
}
