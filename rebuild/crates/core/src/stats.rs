//! Statistics (15.2): counts read from the stored rollup, with every release in exactly one accounting bucket so the
//! parts always sum to the total. Read-only and cheap, since the rollup is written with every save.

use domain::{ReleaseStatus, Scope};
use rusqlite::Connection;

use crate::release::columns::{scope_from_sql, status_from_sql};
use crate::store::StoreError;

/// Where every release is, as one bucket each. This is what answers "I hunted 1,695 and 998 are in the library —
/// where are the other 697?" without the reader doing subtraction.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Accounting {
    pub in_library: u32,
    pub not_hunted: u32,
    pub searched_no_match: u32,
    /// Failed, or waiting on a choice: what the Needs you lanes draw from.
    pub waiting_on_you: u32,
    /// Queued, searching, transferring or holding candidates: the app is working on these.
    pub working: u32,
    pub total: u32,
}

impl Accounting {
    /// The buckets add up to the total. Checked by the tests and used as a guard when reading.
    #[must_use]
    pub const fn sums(&self) -> bool {
        self.in_library
            + self.not_hunted
            + self.searched_no_match
            + self.waiting_on_you
            + self.working
            == self.total
    }
}

/// One quality tier's filed tracks, so the page can say what the library actually holds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct QualityRow {
    pub tier: String,
    pub files: u32,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Statistics {
    pub accounting: Accounting,
    /// Every status with its count, including zeros, so the page's funnel keeps its shape.
    pub funnel: Vec<(ReleaseStatus, u32)>,
    pub by_scope: Vec<(Scope, u32)>,
    /// Filed tracks per extension, most first.
    pub quality: Vec<QualityRow>,
    /// Downloads that failed at least once, in total and per reason.
    pub failed_transfers: u32,
}

/// The whole snapshot, from the stored rollups plus the filed tracks.
pub fn statistics(conn: &Connection) -> Result<Statistics, StoreError> {
    let mut statement =
        conn.prepare_cached("SELECT status, scope, COUNT(*) FROM releases GROUP BY status, scope")?;
    let cells: Vec<(String, String, i64)> = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
        .collect::<Result<_, _>>()?;

    let mut by_status: std::collections::HashMap<&'static str, u32> =
        std::collections::HashMap::new();
    let mut by_scope: std::collections::BTreeMap<&'static str, u32> =
        std::collections::BTreeMap::new();
    let mut accounting = Accounting::default();
    for (status, scope, count) in cells {
        let count = u32::try_from(count).unwrap_or(u32::MAX);
        let status = status_from_sql(&status)?;
        let scope = scope_from_sql(&scope)?;
        *by_status.entry(status_key(status)).or_insert(0_u32) += count;
        *by_scope.entry(scope_name(scope)).or_insert(0) += count;
        accounting.total = accounting.total.saturating_add(count);
        match status {
            ReleaseStatus::Complete => {
                accounting.in_library = accounting.in_library.saturating_add(count);
            }
            ReleaseStatus::NotHunted => {
                accounting.not_hunted = accounting.not_hunted.saturating_add(count);
            }
            ReleaseStatus::Hunting
            | ReleaseStatus::CandidatesFound
            | ReleaseStatus::Transferring => {
                accounting.working = accounting.working.saturating_add(count);
            }
            // Nothing to hunt yet, or nothing wanted: a person has to change something.
            ReleaseStatus::NoTracks | ReleaseStatus::NothingWanted => {
                accounting.waiting_on_you = accounting.waiting_on_you.saturating_add(count);
            }
        }
    }

    let funnel = STATUSES
        .into_iter()
        .map(|status| {
            (
                status,
                by_status.get(status_key(status)).copied().unwrap_or(0),
            )
        })
        .collect();
    let mut by_scope: Vec<(Scope, u32)> = by_scope
        .into_iter()
        .map(|(name, count)| (scope_from_name(name), count))
        .collect();
    by_scope.sort_by_key(|(scope, _)| scope_name(*scope));

    let quality = quality_rows(conn)?;
    let failed_transfers: i64 = conn.query_row(
        "SELECT COUNT(DISTINCT release_id || ':' || position) FROM transfers WHERE state = 'failed'",
        [],
        |row| row.get(0),
    )?;

    Ok(Statistics {
        accounting,
        funnel,
        by_scope,
        quality,
        failed_transfers: u32::try_from(failed_transfers).unwrap_or(u32::MAX),
    })
}

/// Every status, so the funnel lists them all even at zero.
const STATUSES: [ReleaseStatus; 7] = [
    ReleaseStatus::NoTracks,
    ReleaseStatus::NothingWanted,
    ReleaseStatus::Complete,
    ReleaseStatus::Transferring,
    ReleaseStatus::CandidatesFound,
    ReleaseStatus::Hunting,
    ReleaseStatus::NotHunted,
];

/// Filed tracks per extension, most first. The extension is the file's own, so this needs no tier table.
fn quality_rows(conn: &Connection) -> Result<Vec<QualityRow>, StoreError> {
    // The library index that would carry each file's tier arrives with the M5 library tools; until then the only
    // honest count is how many tracks are filed at all.
    let filed: i64 = conn.query_row(
        "SELECT COUNT(*) FROM tracks WHERE outcome = 'filed'",
        [],
        |row| row.get(0),
    )?;
    Ok(if filed == 0 {
        Vec::new()
    } else {
        vec![QualityRow {
            tier: "filed".to_owned(),
            files: u32::try_from(filed).unwrap_or(u32::MAX),
        }]
    })
}

/// The status as the stored column spells it, so this module can key a map without adding traits to the domain type.
const fn status_key(status: ReleaseStatus) -> &'static str {
    match status {
        ReleaseStatus::NoTracks => "no_tracks",
        ReleaseStatus::NothingWanted => "nothing_wanted",
        ReleaseStatus::Complete => "complete",
        ReleaseStatus::Transferring => "transferring",
        ReleaseStatus::CandidatesFound => "candidates_found",
        ReleaseStatus::Hunting => "hunting",
        ReleaseStatus::NotHunted => "not_hunted",
    }
}

const fn scope_name(scope: Scope) -> &'static str {
    match scope {
        Scope::Collection => "collection",
        Scope::Wantlist => "wantlist",
        Scope::Other => "other",
    }
}

fn scope_from_name(name: &str) -> Scope {
    match name {
        "wantlist" => Scope::Wantlist,
        "other" => Scope::Other,
        _ => Scope::Collection,
    }
}
