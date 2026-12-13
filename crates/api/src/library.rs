//! The library list.

use domain::{ReleaseStatus, Scope, TrackProgress};
use dss_core::release::{
    self, AsciiUpper, Decade, Facets, Letter, ListPage, ListQuery, ReleaseSummary, SearchActivity,
    SortKey,
};
use serde::{Deserialize, Serialize};
use specta::Type;

use crate::{Api, CommandError, ipc_id};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseRow {
    pub id: u32,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub thumb_url: Option<String>,
    pub scope: ScopeDto,
    pub status: StatusDto,
    /// A hunt is on: searches run or wait, and the release shows "Stop".
    pub hunting: bool,
    pub search: SearchActivityDto,
    pub wanted: u32,
    pub filed: u32,
    /// Where this release's tracks stand, for the list's progress bar. The buckets sum to the track count.
    pub progress: TrackProgressDto,
}

/// One release's tracks, split into the bar's buckets. `filed` and `found` are green (done, then ready),
/// `downloading` is moving, `remaining` needs a hunt, `unwanted` stays empty.
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct TrackProgressDto {
    pub filed: u32,
    /// A missing track with a kept source above the quality floor.
    pub found: u32,
    pub downloading: u32,
    /// A missing track with only a below-floor source, or with no source at all.
    pub remaining: u32,
    pub unwanted: u32,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum ScopeDto {
    Collection,
    Wantlist,
    Other,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum StatusDto {
    NoTracks,
    Complete,
    NothingWanted,
    Transferring,
    CandidatesFound,
    Hunting,
    NotHunted,
}

#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SearchActivityDto {
    Idle,
    Queued,
    Searching,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub enum SortDto {
    Artist,
    ArtistDesc,
    Title,
    TitleDesc,
    Year,
    YearAsc,
    Added,
    AddedAsc,
    Finished,
    FinishedAsc,
    Searched,
    SearchedAsc,
}

/// `start` names the decade by its first year: 1990 is 1990–1999.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DecadeDto {
    Of { start: u16 },
    Unknown,
}

/// First character of the artist: one letter A–Z, or anything else.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LetterDto {
    Alpha { letter: char },
    Other,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListRequest {
    pub scope: Option<ScopeDto>,
    pub status: Option<StatusDto>,
    pub incomplete: bool,
    pub genre: Option<String>,
    pub style: Option<String>,
    pub decade: Option<DecadeDto>,
    pub letter: Option<LetterDto>,
    pub text: Option<String>,
    pub sort: SortDto,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct LibraryPage {
    pub rows: Vec<ReleaseRow>,
    pub total: u32,
    pub facets: FacetsDto,
}

/// Counts per value, each under every filter but its own.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FacetsDto {
    pub scopes: Vec<Count<ScopeDto>>,
    pub statuses: Vec<Count<StatusDto>>,
    pub genres: Vec<Count<String>>,
    /// The finer Discogs axis, most common first: what the chip row in the reference app filters by.
    pub styles: Vec<Count<String>>,
    pub decades: Vec<Count<DecadeDto>>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Count<T> {
    pub value: T,
    pub count: u32,
}

/// One page of the library list.
pub async fn list_releases<D, S, C>(
    api: &Api<D, S, C>,
    request: ListRequest,
) -> Result<LibraryPage, CommandError> {
    let query = list_query(request)?;
    let page = api
        .app
        .read(move |conn| release::list_releases(conn, &query))
        .await?;
    library_page(page)
}

pub fn list_query(request: ListRequest) -> Result<ListQuery, CommandError> {
    let letter = match request.letter {
        None => None,
        Some(LetterDto::Other) => Some(Letter::Other),
        Some(LetterDto::Alpha { letter }) => {
            Some(Letter::Alpha(AsciiUpper::new(letter).ok_or_else(|| {
                CommandError::Invalid {
                    message: format!("{letter:?} is not a letter from A to Z"),
                }
            })?))
        }
    };
    let decade = match request.decade {
        None => None,
        Some(DecadeDto::Unknown) => Some(Decade::Unknown),
        Some(DecadeDto::Of { start }) if start % 10 == 0 => Some(Decade::Of(start)),
        Some(DecadeDto::Of { start }) => {
            return Err(CommandError::Invalid {
                message: format!("{start} does not start a decade"),
            });
        }
    };
    Ok(ListQuery {
        scope: request.scope.map(scope_from_dto),
        // A library list never widens its scope: "include wantlist" is the auto stages' setting, not a filter.
        include_wantlist: false,
        status: request.status.map(status_from_dto),
        incomplete: request.incomplete,
        genre: request.genre,
        genres: Vec::new(),
        style: request.style,
        styles: Vec::new(),
        decade,
        letter,
        text: request.text,
        sort: match request.sort {
            SortDto::Artist => SortKey::Artist,
            SortDto::ArtistDesc => SortKey::ArtistDesc,
            SortDto::Title => SortKey::Title,
            SortDto::TitleDesc => SortKey::TitleDesc,
            SortDto::Year => SortKey::Year,
            SortDto::YearAsc => SortKey::YearAsc,
            SortDto::Added => SortKey::Added,
            SortDto::AddedAsc => SortKey::AddedAsc,
            SortDto::Finished => SortKey::Finished,
            SortDto::FinishedAsc => SortKey::FinishedAsc,
            SortDto::Searched => SortKey::Searched,
            SortDto::SearchedAsc => SortKey::SearchedAsc,
        },
        offset: request.offset,
        limit: request.limit,
    })
}

fn library_page(page: ListPage) -> Result<LibraryPage, CommandError> {
    let Facets {
        scopes,
        statuses,
        genres,
        styles,
        decades,
    } = page.facets;
    Ok(LibraryPage {
        rows: page
            .rows
            .iter()
            .map(release_row)
            .collect::<Result<_, _>>()?,
        total: page.total,
        facets: FacetsDto {
            scopes: counts(scopes, scope_dto),
            statuses: counts(statuses, status_dto),
            genres: counts(genres, |genre| genre),
            styles: counts(styles, |style| style),
            decades: counts(decades, |decade| match decade {
                Decade::Of(start) => DecadeDto::Of { start },
                Decade::Unknown => DecadeDto::Unknown,
            }),
        },
    })
}

fn counts<K, T>(values: Vec<(K, u32)>, to_dto: impl Fn(K) -> T) -> Vec<Count<T>> {
    values
        .into_iter()
        .map(|(value, count)| Count {
            value: to_dto(value),
            count,
        })
        .collect()
}

pub fn release_row(summary: &ReleaseSummary) -> Result<ReleaseRow, CommandError> {
    Ok(ReleaseRow {
        id: ipc_id(summary.id)?,
        artist: summary.artist.clone(),
        title: summary.title.clone(),
        year: summary.year,
        thumb_url: summary.thumb_url.clone(),
        scope: scope_dto(summary.scope),
        status: status_dto(summary.rollup.status()),
        hunting: summary.rollup.hunting,
        search: search_dto(summary.search),
        wanted: summary.rollup.wanted,
        filed: summary.rollup.filed,
        progress: progress_dto(summary.progress),
    })
}

const fn progress_dto(progress: TrackProgress) -> TrackProgressDto {
    TrackProgressDto {
        filed: progress.filed,
        found: progress.found,
        downloading: progress.downloading,
        remaining: progress.remaining,
        unwanted: progress.unwanted,
    }
}

const fn scope_dto(scope: Scope) -> ScopeDto {
    match scope {
        Scope::Collection => ScopeDto::Collection,
        Scope::Wantlist => ScopeDto::Wantlist,
        Scope::Other => ScopeDto::Other,
    }
}

pub(crate) const fn scope_from_dto(scope: ScopeDto) -> Scope {
    match scope {
        ScopeDto::Collection => Scope::Collection,
        ScopeDto::Wantlist => Scope::Wantlist,
        ScopeDto::Other => Scope::Other,
    }
}

const fn status_dto(status: ReleaseStatus) -> StatusDto {
    match status {
        ReleaseStatus::NoTracks => StatusDto::NoTracks,
        ReleaseStatus::Complete => StatusDto::Complete,
        ReleaseStatus::NothingWanted => StatusDto::NothingWanted,
        ReleaseStatus::Transferring => StatusDto::Transferring,
        ReleaseStatus::CandidatesFound => StatusDto::CandidatesFound,
        ReleaseStatus::Hunting => StatusDto::Hunting,
        ReleaseStatus::NotHunted => StatusDto::NotHunted,
    }
}

const fn status_from_dto(status: StatusDto) -> ReleaseStatus {
    match status {
        StatusDto::NoTracks => ReleaseStatus::NoTracks,
        StatusDto::Complete => ReleaseStatus::Complete,
        StatusDto::NothingWanted => ReleaseStatus::NothingWanted,
        StatusDto::Transferring => ReleaseStatus::Transferring,
        StatusDto::CandidatesFound => ReleaseStatus::CandidatesFound,
        StatusDto::Hunting => ReleaseStatus::Hunting,
        StatusDto::NotHunted => ReleaseStatus::NotHunted,
    }
}

const fn search_dto(search: SearchActivity) -> SearchActivityDto {
    match search {
        SearchActivity::Idle => SearchActivityDto::Idle,
        SearchActivity::Queued => SearchActivityDto::Queued,
        SearchActivity::Searching => SearchActivityDto::Searching,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(decade: Option<DecadeDto>) -> ListRequest {
        ListRequest {
            scope: None,
            status: None,
            incomplete: false,
            genre: None,
            style: None,
            decade,
            letter: None,
            text: None,
            sort: SortDto::Artist,
            offset: 0,
            limit: 10,
        }
    }

    #[test]
    fn a_decade_starts_on_a_multiple_of_ten() {
        let query = list_query(request(Some(DecadeDto::Of { start: 1990 }))).unwrap();
        assert_eq!(query.decade, Some(Decade::Of(1990)));

        let refused = list_query(request(Some(DecadeDto::Of { start: 1995 })));
        assert!(
            matches!(refused, Err(CommandError::Invalid { .. })),
            "{refused:?}"
        );
    }

    #[test]
    fn a_letter_is_one_of_a_to_z() {
        let refused = list_query(ListRequest {
            letter: Some(LetterDto::Alpha { letter: '1' }),
            ..request(None)
        });
        assert!(
            matches!(refused, Err(CommandError::Invalid { .. })),
            "{refused:?}"
        );
    }
}
