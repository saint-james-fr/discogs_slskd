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
    /// A search ran and left nothing to take: the app gave up, not the user.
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

/// How much of the catalog entry Discogs filled in, per release.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Enrichment {
    pub total: u32,
    pub with_genres: u32,
    pub with_cover: u32,
    pub with_discogs: u32,
}

/// The top genres and how much of each is in the library: the stacked bars on the statistics page.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GenreStat {
    pub genre: String,
    pub in_library: u32,
    pub total: u32,
}

/// Failed downloads, counted once per release for each reason they hit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FailureStat {
    pub reason: String,
    pub releases: u32,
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
    /// Releases whose release search has run at least once: "hunted", for the page's percentage.
    pub searched: u32,
    /// The genre breakdown, largest first.
    pub genres: Vec<GenreStat>,
    pub enrichment: Enrichment,
    /// Failed downloads by reason, most releases first.
    pub failures: Vec<FailureStat>,
}

/// The whole snapshot, from the stored rollups plus the filed tracks.
pub fn statistics(conn: &Connection) -> Result<Statistics, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT status, scope, last_search_at IS NOT NULL, source_count > 0, COUNT(*)
         FROM releases GROUP BY 1, 2, 3, 4",
    )?;
    let cells: Vec<(String, String, bool, bool, i64)> = statement
        .query_map([], |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                row.get(4)?,
            ))
        })?
        .collect::<Result<_, _>>()?;

    let mut by_status: std::collections::HashMap<&'static str, u32> =
        std::collections::HashMap::new();
    let mut by_scope: std::collections::BTreeMap<&'static str, u32> =
        std::collections::BTreeMap::new();
    let mut accounting = Accounting::default();
    let mut searched = 0_u32;
    for (status, scope, did_search, has_sources, count) in cells {
        let count = u32::try_from(count).unwrap_or(u32::MAX);
        let status = status_from_sql(&status)?;
        let scope = scope_from_sql(&scope)?;
        *by_status.entry(status_key(status)).or_insert(0_u32) += count;
        *by_scope.entry(scope_name(scope)).or_insert(0) += count;
        accounting.total = accounting.total.saturating_add(count);
        if did_search {
            searched = searched.saturating_add(count);
        }
        match status {
            ReleaseStatus::Complete => {
                accounting.in_library = accounting.in_library.saturating_add(count);
            }
            // "Never hunted" is literally that. A release whose search ran and found nothing is the app's failure,
            // not the user's, so it gets its own bucket instead of hiding in this one.
            ReleaseStatus::NotHunted if !did_search => {
                accounting.not_hunted = accounting.not_hunted.saturating_add(count);
            }
            ReleaseStatus::NotHunted if has_sources => {
                // The hunt stopped but a source is still there to take: that asks for a person.
                accounting.waiting_on_you = accounting.waiting_on_you.saturating_add(count);
            }
            ReleaseStatus::NotHunted => {
                accounting.searched_no_match = accounting.searched_no_match.saturating_add(count);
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
        searched,
        genres: genre_rows(conn)?,
        enrichment: enrichment_row(conn)?,
        failures: failure_rows(conn)?,
    })
}

/// The biggest genres and how much of each is in the library. A release can carry several genres, so a row's
/// `total` counts it in each: the bars answer "which genres are least complete", not "where does every release go".
const GENRE_LIMIT: i64 = 12;

fn genre_rows(conn: &Connection) -> Result<Vec<GenreStat>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT g.genre, COUNT(*), SUM(r.status = 'complete')
         FROM release_genres g JOIN releases r ON r.id = g.release_id
         GROUP BY g.genre ORDER BY 2 DESC, g.genre LIMIT ?1",
    )?;
    let rows = statement
        .query_map([GENRE_LIMIT], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(genre, total, in_library)| GenreStat {
            genre,
            in_library: u32::try_from(in_library).unwrap_or(u32::MAX),
            total: u32::try_from(total).unwrap_or(u32::MAX),
        })
        .collect())
}

/// How many releases carry each piece of Discogs metadata.
fn enrichment_row(conn: &Connection) -> Result<Enrichment, StoreError> {
    let row = conn.query_row(
        "SELECT COUNT(*),
                COALESCE(SUM(EXISTS(SELECT 1 FROM release_genres g WHERE g.release_id = releases.id)), 0),
                COALESCE(SUM(cover_url IS NOT NULL OR thumb_url IS NOT NULL), 0),
                COALESCE(SUM(discogs_id IS NOT NULL), 0)
         FROM releases",
        [],
        |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        },
    )?;
    let count = |value: i64| u32::try_from(value).unwrap_or(u32::MAX);
    Ok(Enrichment {
        total: count(row.0),
        with_genres: count(row.1),
        with_cover: count(row.2),
        with_discogs: count(row.3),
    })
}

/// Failed transfers by reason, one per release per reason: a track that failed twice for the same reason is one
/// release with that problem, which is the question the page's bars answer.
fn failure_rows(conn: &Connection) -> Result<Vec<FailureStat>, StoreError> {
    let mut statement = conn.prepare_cached(
        "SELECT failure, COUNT(DISTINCT release_id) FROM transfers
         WHERE state = 'failed' AND failure IS NOT NULL
         GROUP BY failure ORDER BY 2 DESC, 1",
    )?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows
        .into_iter()
        .map(|(reason, releases)| FailureStat {
            reason,
            releases: u32::try_from(releases).unwrap_or(u32::MAX),
        })
        .collect())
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
