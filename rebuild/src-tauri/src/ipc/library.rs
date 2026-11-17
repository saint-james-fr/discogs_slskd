//! The library list and the release page.

use domain::{ReleaseId, ReleaseStatus, Scope, Track};
use dss_core::App;
use dss_core::release::{
    self, AsciiUpper, Decade, Facets, Letter, ListPage, ListQuery, ReleaseSummary, SearchActivity,
    SortKey,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use super::{CommandError, ipc_id};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseRow {
    pub id: u32,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub thumb_url: Option<String>,
    pub scope: ScopeDto,
    pub status: StatusDto,
    pub search: SearchActivityDto,
    pub wanted: u32,
    pub filed: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ReleaseView {
    pub release: ReleaseRow,
    pub genres: Vec<String>,
    pub styles: Vec<String>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub format: Option<String>,
    pub cover_url: Option<String>,
    pub discogs_url: Option<String>,
    pub tracks: Vec<TrackRow>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct TrackRow {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
    pub wanted: bool,
    pub filed: bool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum ScopeDto {
    Collection,
    Wantlist,
    Other,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum StatusDto {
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
pub(super) enum SearchActivityDto {
    Idle,
    Queued,
    Searching,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum SortDto {
    Artist,
    Title,
    Year,
    Added,
}

/// `start` names the decade by its first year: 1990 is 1990–1999.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum DecadeDto {
    Of { start: u16 },
    Unknown,
}

/// First character of the artist: one letter A–Z, or anything else.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum LetterDto {
    Alpha { letter: char },
    Other,
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ListRequest {
    pub scope: Option<ScopeDto>,
    pub status: Option<StatusDto>,
    pub genre: Option<String>,
    pub decade: Option<DecadeDto>,
    pub letter: Option<LetterDto>,
    pub text: Option<String>,
    pub sort: SortDto,
    pub offset: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LibraryPage {
    pub rows: Vec<ReleaseRow>,
    pub total: u32,
    pub facets: FacetsDto,
}

/// Counts per value, each under every filter but its own.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct FacetsDto {
    pub scopes: Vec<Count<ScopeDto>>,
    pub statuses: Vec<Count<StatusDto>>,
    pub genres: Vec<Count<String>>,
    pub decades: Vec<Count<DecadeDto>>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct Count<T> {
    pub value: T,
    pub count: u32,
}

#[tauri::command]
#[specta::specta]
pub(super) async fn list_releases(
    app: State<'_, App>,
    request: ListRequest,
) -> Result<LibraryPage, CommandError> {
    let query = list_query(request)?;
    let page = app
        .read(move |conn| release::list_releases(conn, &query))
        .await?;
    library_page(page)
}

#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn get_release(
    app: State<'_, App>,
    release_id: u32,
) -> Result<Option<ReleaseView>, CommandError> {
    let id = ReleaseId(i64::from(release_id));
    let Some(detail) = app.read(move |conn| release::get_release(conn, id)).await? else {
        return Ok(None);
    };
    let catalog = detail.catalog;
    Ok(Some(ReleaseView {
        release: release_row(&detail.summary)?,
        genres: catalog.genres,
        styles: catalog.styles,
        label: catalog.label,
        catalog_number: catalog.catalog_number,
        format: catalog.format,
        cover_url: catalog.cover_url,
        discogs_url: detail
            .discogs
            .map(|discogs| format!("https://www.discogs.com/release/{}", discogs.0)),
        tracks: detail.tracks.iter().map(track_row).collect(),
    }))
}

fn list_query(request: ListRequest) -> Result<ListQuery, CommandError> {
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
        status: request.status.map(status_from_dto),
        genre: request.genre,
        decade,
        letter,
        text: request.text,
        sort: match request.sort {
            SortDto::Artist => SortKey::Artist,
            SortDto::Title => SortKey::Title,
            SortDto::Year => SortKey::Year,
            SortDto::Added => SortKey::Added,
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

fn release_row(summary: &ReleaseSummary) -> Result<ReleaseRow, CommandError> {
    Ok(ReleaseRow {
        id: ipc_id(summary.id)?,
        artist: summary.artist.clone(),
        title: summary.title.clone(),
        year: summary.year,
        thumb_url: summary.thumb_url.clone(),
        scope: scope_dto(summary.scope),
        status: status_dto(summary.rollup.status()),
        search: search_dto(summary.search),
        wanted: summary.rollup.wanted,
        filed: summary.rollup.filed,
    })
}

const fn scope_dto(scope: Scope) -> ScopeDto {
    match scope {
        Scope::Collection => ScopeDto::Collection,
        Scope::Wantlist => ScopeDto::Wantlist,
        Scope::Other => ScopeDto::Other,
    }
}

const fn scope_from_dto(scope: ScopeDto) -> Scope {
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

fn track_row(track: &Track) -> TrackRow {
    TrackRow {
        position: track.position.0.clone(),
        title: track.title.clone(),
        duration_seconds: track
            .duration
            .map(|duration| u32::try_from(duration.as_secs()).unwrap_or(u32::MAX)),
        wanted: track.wanted,
        filed: track.outcome.is_filed(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(decade: Option<DecadeDto>) -> ListRequest {
        ListRequest {
            scope: None,
            status: None,
            genre: None,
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
