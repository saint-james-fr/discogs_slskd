//! The library list: filters, sort keys, paging and facet counts, all on the stored rollup columns.

use std::collections::BTreeMap;

use domain::{Position, ReleaseId, ReleaseStatus, Scope, TrackProgress};
use rusqlite::{Connection, ToSql};

use super::columns::{from_i64, scope_from_sql, scope_to_sql, status_from_sql, status_to_sql};
use super::store::load_releases;
use super::summary::{ReleaseSummary, SUMMARY_COLUMNS, summary_from_row};
use crate::peers::{read_peer_filters, store_now};
use crate::settings::read_ranking;
use crate::store::StoreError;

/// Rows per page beyond which a request is cut down.
const MAX_PAGE: u32 = 500;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ListQuery {
    pub scope: Option<Scope>,
    /// The auto stages' scope: the collection plus the wantlist. A scope, not a filter, so the stored library
    /// filter never carries it and a manual "Other" release never becomes automatic.
    pub include_wantlist: bool,
    pub status: Option<ReleaseStatus>,
    /// A wanted track is missing and no download is running, so the album is waiting on something rather than
    /// already moving. The Library's "Incomplete" tab; active downloads belong under their own status.
    pub incomplete: bool,
    pub genre: Option<String>,
    /// Any value matches; values within the dimension are combined with OR. The auto scope can pick several genres at once.
    pub genres: Vec<String>,
    /// The finer Discogs axis: "House", "IDM". A release can carry several.
    pub style: Option<String>,
    /// Any value matches; values within the dimension are combined with OR.
    pub styles: Vec<String>,
    pub decade: Option<Decade>,
    pub letter: Option<Letter>,
    /// Words matched as prefixes against artist and title, accents ignored.
    pub text: Option<String>,
    pub sort: SortKey,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum SortKey {
    #[default]
    Artist,
    ArtistDesc,
    Title,
    TitleDesc,
    /// Newest year first, unknown years last.
    Year,
    /// Oldest year first, unknown years last.
    YearAsc,
    /// Most recently added to Discogs first.
    Added,
    /// Least recently added to Discogs first.
    AddedAsc,
    /// Most recent filing first: when a track last landed in the library, an incomplete album included.
    Finished,
    /// Oldest filing first, never-filed last.
    FinishedAsc,
    /// Most recently searched first, never-searched last: how you find what the app gave up on.
    Searched,
    /// Least recently searched first, never-searched last.
    SearchedAsc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Decade {
    /// Named by its first year, a multiple of 10: 1990 is 1990–1999.
    Of(u16),
    Unknown,
}

/// First character of the artist: a letter, or anything else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Letter {
    Alpha(AsciiUpper),
    Other,
}

/// An ASCII letter A–Z.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AsciiUpper(char);

impl AsciiUpper {
    pub fn new(letter: char) -> Option<Self> {
        let upper = letter.to_ascii_uppercase();
        upper.is_ascii_uppercase().then_some(Self(upper))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListPage {
    pub rows: Vec<ReleaseSummary>,
    /// Releases matching every filter, across all pages.
    pub total: u32,
    pub facets: Facets,
}

/// Counts per value, each under every filter but its own, so picking a value doesn't hide the others.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Facets {
    pub scopes: Vec<(Scope, u32)>,
    pub statuses: Vec<(ReleaseStatus, u32)>,
    /// Most common first.
    pub genres: Vec<(String, u32)>,
    /// Most common first, beside the genres: the axis a collector filters by.
    pub styles: Vec<(String, u32)>,
    /// Oldest first, unknown last.
    pub decades: Vec<(Decade, u32)>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Dimension {
    Scope,
    Status,
    Incomplete,
    Genre,
    Style,
    Decade,
}

const SCOPES: [Scope; 3] = [Scope::Collection, Scope::Wantlist, Scope::Other];
const STATUSES: [ReleaseStatus; 7] = [
    ReleaseStatus::NoTracks,
    ReleaseStatus::NothingWanted,
    ReleaseStatus::Complete,
    ReleaseStatus::Transferring,
    ReleaseStatus::CandidatesFound,
    ReleaseStatus::Hunting,
    ReleaseStatus::NotHunted,
];

/// One page, its total and the facets, in three queries: the page, one count per scope × status × decade
/// (from which the total and those three facets are summed), and the genre counts.
pub fn list_releases(conn: &Connection, query: &ListQuery) -> Result<ListPage, StoreError> {
    let rows = page(conn, query)?;
    let cube = cube(conn, query)?;
    let total = cube
        .iter()
        .filter(|cell| cell.matches(query, None))
        .map(|cell| cell.count)
        .sum();
    let mut decades = BTreeMap::new();
    for cell in cube
        .iter()
        .filter(|cell| cell.matches(query, Some(Dimension::Decade)))
    {
        *decades.entry(cell.decade).or_insert(0) += cell.count;
    }
    Ok(ListPage {
        rows,
        total,
        facets: Facets {
            scopes: tally(&cube, query, Dimension::Scope, &SCOPES, |cell| cell.scope),
            statuses: tally(&cube, query, Dimension::Status, &STATUSES, |cell| {
                cell.status
            }),
            genres: genres(conn, query)?,
            styles: styles(conn, query)?,
            decades: decades.into_iter().collect(),
        },
    })
}

fn page(conn: &Connection, query: &ListQuery) -> Result<Vec<ReleaseSummary>, StoreError> {
    if query.limit == 0 {
        return Ok(Vec::new());
    }
    let limit = query.limit.min(MAX_PAGE);
    let filter = Filter::of(query, &[]);
    let order = order_by(query.sort);
    let mut params = filter.params();
    params.push(&limit);
    params.push(&query.offset);
    let mut statement = conn.prepare_cached(&format!(
        "SELECT {} FROM releases r {} ORDER BY {order} LIMIT ? OFFSET ?",
        *SUMMARY_COLUMNS,
        filter.where_clause()
    ))?;
    let mut rows = statement.query(params.as_slice())?;
    let mut summaries = Vec::new();
    while let Some(row) = rows.next()? {
        summaries.push(summary_from_row(row)?);
    }
    enrich_progress(conn, &mut summaries)?;
    Ok(summaries)
}

/// The exact per-track partition, for the rows the bar can paint and a source can be ranked for. A row with no kept
/// source, or one nobody hunts, already carries the rollup's answer: ranking it would load a release to learn nothing
/// the stored counts don't say.
fn enrich_progress(conn: &Connection, rows: &mut [ReleaseSummary]) -> Result<(), StoreError> {
    if !rows.iter().any(rankable) {
        return Ok(());
    }
    let now = store_now(conn)?;
    let rules = read_ranking(conn)?;
    let peers = read_peer_filters(conn, now)?;
    let ids: Vec<ReleaseId> = rows
        .iter()
        .filter(|row| rankable(row))
        .map(|row| row.id)
        .collect();
    let releases = load_releases(conn, &ids)?;
    for row in rows.iter_mut().filter(|row| rankable(row)) {
        let Some(release) = releases.get(&row.id) else {
            continue;
        };
        row.progress = TrackProgress::ranked(release, rules, &peers);
    }
    Ok(())
}

/// A hunted release with sources: the only shape whose bar distinguishes found tracks from remaining ones.
fn rankable(row: &ReleaseSummary) -> bool {
    row.rollup.sources > 0
        && matches!(
            row.rollup.status(),
            ReleaseStatus::CandidatesFound | ReleaseStatus::Hunting | ReleaseStatus::Transferring
        )
}

/// Every release under the filters (paging aside) whose wanted tracks are missing and nobody hunts: what "hunt
/// these" applies to.
pub(crate) fn huntable(conn: &Connection, query: &ListQuery) -> Result<Vec<ReleaseId>, StoreError> {
    let mut filter = Filter::of(query, &[]);
    filter.add(
        "r.status = ?",
        [Param::Text(
            status_to_sql(ReleaseStatus::NotHunted).to_owned(),
        )],
    );
    // Stop hunting pauses a release until a manual Hunt, so Auto and bulk hunts leave it alone.
    filter.add("r.hunt_paused_at IS NULL", std::iter::empty());
    let mut statement = conn.prepare_cached(&format!(
        "SELECT r.id FROM releases r {} ORDER BY {}",
        filter.where_clause(),
        order_by(query.sort)
    ))?;
    let ids = statement
        .query_map(filter.params().as_slice(), |row| row.get(0).map(ReleaseId))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

/// Releases under the filters (paging aside) that have a track waiting for another automatic try: what "retry
/// these" applies to (10.5). A release with a retryable track is, by construction, one whose download failed.
pub(crate) fn retryable(
    conn: &Connection,
    query: &ListQuery,
) -> Result<Vec<ReleaseId>, StoreError> {
    Ok(retrying(conn, query)?
        .into_iter()
        .map(|row| row.release)
        .collect())
}

/// One release in Handling (10.3): the track that failed, which try is coming, and when.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Retrying {
    pub release: ReleaseId,
    pub artist: String,
    pub title: String,
    /// Discogs' thumbnail, so a Handling row draws the same art as every other release row.
    pub thumb_url: Option<String>,
    pub track: Position,
    /// Automatic tries already spent on that track.
    pub attempts: u32,
    /// When the next try runs, in milliseconds since the epoch.
    pub next_try_at: i64,
}

/// Releases with a track still in its retry ladder, sooner first: the app is handling these without the user.
pub(crate) fn retrying(conn: &Connection, query: &ListQuery) -> Result<Vec<Retrying>, StoreError> {
    let filter = Filter::of(query, &[]);
    let mut statement = conn.prepare_cached(&format!(
        "SELECT r.id, r.artist, r.title, r.thumb_url, t.position, t.retry_attempts, t.retry_next_try_at
         FROM releases r JOIN tracks t ON t.release_id = r.id
         {}
         ORDER BY t.retry_next_try_at, r.artist COLLATE NOCASE, t.ordinal",
        match filter.where_clause() {
            clause if clause.is_empty() => "WHERE t.retry_next_try_at IS NOT NULL".to_owned(),
            clause => format!("{clause} AND t.retry_next_try_at IS NOT NULL"),
        }
    ))?;
    let rows = statement
        .query_map(filter.params().as_slice(), |row| {
            Ok((
                ReleaseId(row.get(0)?),
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, Option<String>>(3)?,
                Position(row.get(4)?),
                row.get::<_, i64>(5)?,
                row.get::<_, i64>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(
            |(release, artist, title, thumb_url, track, attempts, next_try_at)| {
                Ok(Retrying {
                    release,
                    artist,
                    title,
                    thumb_url,
                    track,
                    attempts: from_i64(attempts, "tracks.retry_attempts")?,
                    next_try_at,
                })
            },
        )
        .collect()
}

/// Releases the auto stages see: the filter's rows (paging aside), with the status and scope `plan` decides on.
#[cfg_attr(
    not(any(debug_assertions, feature = "testing")),
    expect(
        unreachable_pub,
        reason = "pub so `dss_core::testing` can re-export it"
    )
)]
pub fn auto_scoped(
    conn: &Connection,
    query: &ListQuery,
) -> Result<Vec<domain::Scoped>, StoreError> {
    let mut filter = Filter::of(query, &[]);
    filter.add("r.hunt_paused_at IS NULL", std::iter::empty());
    let mut statement = conn.prepare_cached(&format!(
        "SELECT r.id, r.status, r.scope FROM releases r {} ORDER BY {}",
        filter.where_clause(),
        order_by(query.sort)
    ))?;
    let rows = statement
        .query_map(filter.params().as_slice(), |row| {
            Ok((
                ReleaseId(row.get(0)?),
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    rows.into_iter()
        .map(|(id, status, scope)| {
            Ok(domain::Scoped {
                id,
                status: status_from_sql(&status)?,
                // "In the auto scope" is what the planner means: the collection, and the wantlist when the user
                // widened the scope. The query itself already chose which rows, so this only says it was on purpose.
                in_collection: matches!(
                    scope_from_sql(&scope)?,
                    Scope::Collection | Scope::Wantlist
                ),
            })
        })
        .collect()
}

/// How many releases still have at least one active transfer. Matches `releases.active_transfer_count`.
pub fn active_downloading_release_count(conn: &Connection) -> Result<usize, StoreError> {
    let count: i64 = conn.query_row(
        "SELECT COUNT(*) FROM releases WHERE active_transfer_count > 0",
        [],
        |row| row.get(0),
    )?;
    Ok(usize::try_from(count).unwrap_or(usize::MAX))
}

/// Id of every release with an active transfer, stable order for bulk cancel.
pub(crate) fn downloading_release_ids(conn: &Connection) -> Result<Vec<ReleaseId>, StoreError> {
    let mut statement =
        conn.prepare_cached("SELECT id FROM releases WHERE active_transfer_count > 0 ORDER BY id")?;
    statement
        .query_map([], |row| row.get(0).map(ReleaseId))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(StoreError::from)
}

/// Releases counted per scope, status and decade, under the other filters.
#[derive(Debug)]
struct Cell {
    scope: Scope,
    status: ReleaseStatus,
    decade: Decade,
    count: u32,
}

impl Cell {
    fn matches(&self, query: &ListQuery, except: Option<Dimension>) -> bool {
        // The status facet counts every status under the other filters; it is what the ownership tabs read, even
        // while the Incomplete tab is the active one.
        let applies = |dimension| {
            except != Some(dimension)
                && !(except == Some(Dimension::Status) && dimension == Dimension::Incomplete)
        };
        (!applies(Dimension::Scope) || query.scope.is_none_or(|scope| scope == self.scope))
            && (!applies(Dimension::Status)
                || query.status.is_none_or(|status| status == self.status))
            && (!applies(Dimension::Incomplete)
                || !query.incomplete
                || matches!(
                    self.status,
                    ReleaseStatus::NotHunted
                        | ReleaseStatus::Hunting
                        | ReleaseStatus::CandidatesFound
                ))
            && (!applies(Dimension::Decade)
                || query.decade.is_none_or(|decade| decade == self.decade))
    }
}

fn cube(conn: &Connection, query: &ListQuery) -> Result<Vec<Cell>, StoreError> {
    let filter = Filter::of(
        query,
        &[
            Dimension::Scope,
            Dimension::Status,
            Dimension::Incomplete,
            Dimension::Decade,
        ],
    );
    let mut statement = conn.prepare_cached(&format!(
        "SELECT r.scope, r.status, r.year / 10 * 10, count(*) FROM releases r {} GROUP BY 1, 2, 3",
        filter.where_clause()
    ))?;
    let mut rows = statement.query(filter.params().as_slice())?;
    let mut cells = Vec::new();
    while let Some(row) = rows.next()? {
        cells.push(Cell {
            scope: scope_from_sql(&row.get::<_, String>(0)?)?,
            status: status_from_sql(&row.get::<_, String>(1)?)?,
            decade: row
                .get::<_, Option<u16>>(2)?
                .map_or(Decade::Unknown, Decade::Of),
            count: from_i64(row.get(3)?, "list.count")?,
        });
    }
    Ok(cells)
}

/// Counts per value of one dimension, in `order`, leaving out values no release has.
fn tally<K: Copy + PartialEq>(
    cube: &[Cell],
    query: &ListQuery,
    dimension: Dimension,
    order: &[K],
    key: impl Fn(&Cell) -> K,
) -> Vec<(K, u32)> {
    order
        .iter()
        .filter_map(|value| {
            let count: u32 = cube
                .iter()
                .filter(|cell| key(cell) == *value && cell.matches(query, Some(dimension)))
                .map(|cell| cell.count)
                .sum();
            (count > 0).then_some((*value, count))
        })
        .collect()
}

fn genres(conn: &Connection, query: &ListQuery) -> Result<Vec<(String, u32)>, StoreError> {
    facet_values(conn, query, "release_genres", "genre", Dimension::Genre)
}

fn styles(conn: &Connection, query: &ListQuery) -> Result<Vec<(String, u32)>, StoreError> {
    facet_values(conn, query, "release_styles", "style", Dimension::Style)
}

/// Counts per value of a many-to-many facet table, under every filter but its own, most common first. Both tables are
/// shaped the same way, so the SQL is written once: the table and column names are literals from the two callers.
fn facet_values(
    conn: &Connection,
    query: &ListQuery,
    table: &'static str,
    column: &'static str,
    dimension: Dimension,
) -> Result<Vec<(String, u32)>, StoreError> {
    let filter = Filter::of(query, &[dimension]);
    let sql = if filter.clauses.is_empty() {
        format!(
            "SELECT {column}, count(*) FROM {table} GROUP BY {column} ORDER BY count(*) DESC, {column}"
        )
    } else {
        format!(
            "SELECT f.{column}, count(*) FROM {table} f JOIN releases r ON r.id = f.release_id {}
             GROUP BY f.{column} ORDER BY count(*) DESC, f.{column}",
            filter.where_clause()
        )
    };
    let mut statement = conn.prepare_cached(&sql)?;
    let mut rows = statement.query(filter.params().as_slice())?;
    let mut counts = Vec::new();
    while let Some(row) = rows.next()? {
        counts.push((row.get(0)?, from_i64(row.get(1)?, "list.facet")?));
    }
    Ok(counts)
}

const fn order_by(sort: SortKey) -> &'static str {
    match sort {
        SortKey::Artist => "r.artist COLLATE NOCASE, r.title COLLATE NOCASE, r.id",
        SortKey::ArtistDesc => "r.artist COLLATE NOCASE DESC, r.title COLLATE NOCASE DESC, r.id",
        SortKey::Title => "r.title COLLATE NOCASE, r.artist COLLATE NOCASE, r.id",
        SortKey::TitleDesc => "r.title COLLATE NOCASE DESC, r.artist COLLATE NOCASE DESC, r.id",
        // Unknown stays last in both directions: it is missing data, not the oldest value.
        SortKey::Year => "r.year IS NULL, r.year DESC, r.artist COLLATE NOCASE, r.id",
        SortKey::YearAsc => "r.year IS NULL, r.year ASC, r.artist COLLATE NOCASE, r.id",
        SortKey::Added => "r.added_at IS NULL, r.added_at DESC, r.artist COLLATE NOCASE, r.id",
        SortKey::AddedAsc => "r.added_at IS NULL, r.added_at ASC, r.artist COLLATE NOCASE, r.id",
        SortKey::Finished => {
            "r.last_filed_at IS NULL, r.last_filed_at DESC, r.artist COLLATE NOCASE, r.id"
        }
        SortKey::FinishedAsc => {
            "r.last_filed_at IS NULL, r.last_filed_at ASC, r.artist COLLATE NOCASE, r.id"
        }
        SortKey::Searched => {
            "r.last_search_at IS NULL, r.last_search_at DESC, r.artist COLLATE NOCASE, r.id"
        }
        SortKey::SearchedAsc => {
            "r.last_search_at IS NULL, r.last_search_at ASC, r.artist COLLATE NOCASE, r.id"
        }
    }
}

/// A `WHERE` clause and its parameters, in order.
#[derive(Debug, Default)]
struct Filter {
    clauses: Vec<String>,
    values: Vec<Param>,
}

#[derive(Debug)]
enum Param {
    Text(String),
    Int(i64),
}

impl Filter {
    /// Every filter in `query` except those on the `without` dimensions.
    fn of(query: &ListQuery, without: &[Dimension]) -> Self {
        let mut filter = Self::default();
        let keep = |dimension| !without.contains(&dimension);
        if let Some(scope) = query.scope.filter(|_| keep(Dimension::Scope)) {
            if scope == Scope::Collection && query.include_wantlist {
                // The widened auto scope: the collection plus the wantlist, in one clause.
                filter.add(
                    "r.scope IN (?, ?)",
                    [
                        Param::Text(scope_to_sql(Scope::Collection).to_owned()),
                        Param::Text(scope_to_sql(Scope::Wantlist).to_owned()),
                    ],
                );
            } else {
                filter.add("r.scope = ?", [Param::Text(scope_to_sql(scope).to_owned())]);
            }
        }
        if let Some(status) = query.status.filter(|_| keep(Dimension::Status)) {
            filter.add(
                "r.status = ?",
                [Param::Text(status_to_sql(status).to_owned())],
            );
        }
        if query.incomplete && keep(Dimension::Incomplete) {
            // A running download is not an incomplete album waiting for attention; it is work in progress.
            let missing = [
                ReleaseStatus::NotHunted,
                ReleaseStatus::Hunting,
                ReleaseStatus::CandidatesFound,
            ]
            .map(|status| Param::Text(status_to_sql(status).to_owned()));
            filter.add("r.status IN (?, ?, ?)", missing);
        }
        if keep(Dimension::Genre) {
            let mut genres = query.genres.clone();
            if let Some(genre) = &query.genre {
                genres.push(genre.clone());
            }
            if !genres.is_empty() {
                let placeholders = vec!["?"; genres.len()].join(", ");
                filter.add(
                    format!(
                        "r.id IN (SELECT release_id FROM release_genres WHERE genre IN ({placeholders}))"
                    ),
                    genres.into_iter().map(Param::Text),
                );
            }
        }
        if keep(Dimension::Style) {
            let mut styles = query.styles.clone();
            if let Some(style) = &query.style {
                styles.push(style.clone());
            }
            if !styles.is_empty() {
                let placeholders = vec!["?"; styles.len()].join(", ");
                filter.add(
                    format!(
                        "r.id IN (SELECT release_id FROM release_styles WHERE style IN ({placeholders}))"
                    ),
                    styles.into_iter().map(Param::Text),
                );
            }
        }
        match query.decade.filter(|_| keep(Dimension::Decade)) {
            Some(Decade::Of(first)) => filter.add(
                "r.year >= ? AND r.year < ?",
                [
                    Param::Int(i64::from(first)),
                    Param::Int(i64::from(first) + 10),
                ],
            ),
            Some(Decade::Unknown) => filter.add("r.year IS NULL", []),
            None => {}
        }
        match query.letter {
            Some(Letter::Alpha(AsciiUpper(letter))) => filter.add(
                "upper(substr(r.artist, 1, 1)) = ?",
                [Param::Text(letter.to_string())],
            ),
            Some(Letter::Other) => {
                filter.add("upper(substr(r.artist, 1, 1)) NOT BETWEEN 'A' AND 'Z'", []);
            }
            None => {}
        }
        if let Some(text) = query.text.as_deref().and_then(fts_query) {
            filter.add(
                "r.id IN (SELECT rowid FROM releases_fts WHERE releases_fts MATCH ?)",
                [Param::Text(text)],
            );
        }
        filter
    }

    fn add(&mut self, clause: impl Into<String>, values: impl IntoIterator<Item = Param>) {
        self.clauses.push(clause.into());
        self.values.extend(values);
    }

    fn where_clause(&self) -> String {
        if self.clauses.is_empty() {
            String::new()
        } else {
            format!("WHERE {}", self.clauses.join(" AND "))
        }
    }

    fn params(&self) -> Vec<&dyn ToSql> {
        self.values
            .iter()
            .map(|value| match value {
                Param::Text(text) => text as &dyn ToSql,
                Param::Int(int) => int as &dyn ToSql,
            })
            .collect()
    }
}

/// Each word as a quoted prefix, so user text never reads as FTS5 syntax. `None` when there are no words.
pub(crate) fn fts_query(text: &str) -> Option<String> {
    let words: Vec<String> = text
        .split_whitespace()
        .map(|word| format!("\"{}\"*", word.replace('"', "\"\"")))
        .collect();
    (!words.is_empty()).then(|| words.join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn user_text_becomes_quoted_prefixes() {
        assert_eq!(fts_query("  "), None);
        assert_eq!(
            fts_query("tender bu"),
            Some("\"tender\"* \"bu\"*".to_owned())
        );
        assert_eq!(fts_query("a\"b OR"), Some("\"a\"\"b\"* \"OR\"*".to_owned()));
    }

    #[test]
    fn only_ascii_letters_are_letters() {
        assert_eq!(AsciiUpper::new('b'), Some(AsciiUpper('B')));
        assert_eq!(AsciiUpper::new('é'), None);
        assert_eq!(AsciiUpper::new('1'), None);
    }
}
