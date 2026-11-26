//! Manual search (P6): the three fields the user types, the optional Discogs link, and the answers Soulseek gives.
//!
//! A search writes nothing. Picking a result is what creates the "Other" release, and it downloads from the folder
//! the page showed rather than asking Soulseek again: answers differ between runs, so replaying the lookup could
//! download a different folder (or nothing) a minute after the user chose.

use std::sync::Arc;

use domain::lookup::CatalogLink;
use domain::{DiscogsId, Position};
use dss_core::App;
use dss_core::manual::ManualError;
use serde::Serialize;
use specta::Type;
use tauri::{AppHandle, State};
use tauri_specta::Event as _;

use super::CommandError;
use super::release::SourceCheckDto;
use super::settings::{QualityTierDto, quality_tier_dto};
use crate::{AppDiscogs, AppEngine};

/// One Discogs search hit, as the manual search page lists it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct MatchDto {
    /// Discogs release ids are small enough for u32 (Specta refuses i64 in DTOs).
    pub discogs: u32,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub label: Option<String>,
    pub format: Option<String>,
    pub catalog_number: Option<String>,
    pub thumb_url: Option<String>,
}

/// The Discogs release a search was linked to: what the page shows under the search bar, and what its results are
/// judged against. The link is optional; without it the typed words are all there is.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct CatalogDto {
    pub discogs: u32,
    pub artist: String,
    pub title: String,
    pub year: Option<u16>,
    pub label: Option<String>,
    pub catalog_number: Option<String>,
    pub format: Option<String>,
    pub thumb_url: Option<String>,
    /// What the folder should hold: the release's tracklist, or the one track that was asked for.
    pub tracks: Vec<PickedTrackDto>,
}

impl From<ManualError> for CommandError {
    fn from(error: ManualError) -> Self {
        match error {
            ManualError::NoToken => Self::Invalid {
                message: "Connect Discogs in Settings first".to_owned(),
            },
            ManualError::Discogs(error) => Self::Unavailable {
                message: error.to_string(),
            },
            // Not a failure the user has to fix: the release they picked is already theirs.
            ManualError::AlreadyHeld { release } => Self::Invalid {
                message: format!(
                    "That release is already in your library (release {}).",
                    release.0
                ),
            },
            ManualError::UnknownSearch | ManualError::UnknownSuggestion => Self::Invalid {
                message: error.to_string(),
            },
            ManualError::Store(error) => Self::from(error),
            ManualError::Release(error) => Self::Internal {
                message: error.to_string(),
            },
            ManualError::Tags(message) => Self::Internal { message },
        }
    }
}

/// Releases Discogs matches for these words, best first. Used by the link autocomplete and "not the release you
/// meant?".
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn search_discogs(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<MatchDto>, CommandError> {
    let found = app
        .search_discogs(&**discogs, &query, limit.unwrap_or(10))
        .await?;
    Ok(found
        .into_iter()
        .map(|found| MatchDto {
            discogs: u32::try_from(found.discogs.0).unwrap_or(u32::MAX),
            artist: found.artist,
            title: found.title,
            year: found.year,
            label: found.label,
            format: found.format,
            catalog_number: found.catalog_number,
            thumb_url: found.thumb_url,
        })
        .collect())
}

/// Keeps the picked release as an "Other" release and opens it. Returns its id.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn keep_manual_release(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    discogs_release: u32,
) -> Result<u32, CommandError> {
    let id = app
        .keep_manual_release(&**discogs, DiscogsId(i64::from(discogs_release)))
        .await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}

/// "Not the release you meant?" (story 13.3): swaps this release's catalog and tracklist for another Discogs
/// release, keeping the tracks already filed. Returns the release to open, which is the same row unless the pick is
/// a release the library already holds.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repick_manual_release(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    release: u32,
    discogs_release: u32,
) -> Result<u32, CommandError> {
    let id = app
        .repick_manual_release(
            &**discogs,
            domain::ReleaseId(i64::from(release)),
            DiscogsId(i64::from(discogs_release)),
        )
        .await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}

/// Use a matched Discogs release as metadata for an unlinked release: catalog, cover and track titles, without
/// linking it or changing what is downloaded. Returns how many filed files were retagged with the new values.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn apply_discogs_metadata(
    app: State<'_, App>,
    discogs: State<'_, Arc<AppDiscogs>>,
    release: u32,
    discogs_release: u32,
) -> Result<u32, CommandError> {
    Ok(app
        .apply_discogs_metadata(
            &**discogs,
            domain::ReleaseId(i64::from(release)),
            DiscogsId(i64::from(discogs_release)),
        )
        .await?)
}

/// One suggestion, as the manual search page lists it: the peer's folder, what it holds, and how it ranks.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct SuggestionDto {
    pub rank: u32,
    pub peer: String,
    pub directory: String,
    /// The folder's own name (or the file's, in track mode), before any catalog named it.
    pub name: String,
    pub tier: QualityTierDto,
    /// The size check. The page only says something when it is not clean.
    pub check: SourceCheckDto,
    /// How many files it holds.
    pub files: u32,
    pub flagged_files: u32,
    /// With a linked catalog: how many of its tracks this folder holds.
    pub covered: Option<u32>,
    /// With a linked catalog: one flag per catalog track, in tracklist order.
    pub coverage: Vec<bool>,
    /// The folder's files as a tracklist, so the page can show them before anything is written (unlinked searches
    /// have no catalog tracklist to show instead).
    pub tracks: Vec<PickedTrackDto>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct PickedTrackDto {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
}

/// What a typed search found on Soulseek: the final answers, and the id a download names.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LookupDto {
    /// Names this lookup in `download_suggestion`. Zero when nothing was asked.
    pub search_id: u32,
    /// The words actually sent, whitespace collapsed.
    pub query: String,
    /// The Discogs release the search was linked to, when it was.
    pub catalog: Option<CatalogDto>,
    pub suggestions: Vec<SuggestionDto>,
    /// Answers hidden because their size contradicted their quality, so "nothing found" can say why.
    pub hidden: u32,
    /// How many peers answered. Tells "nobody answered" apart from "nobody matched".
    pub peers: u32,
    /// How many files those peers offered.
    pub files: u32,
}

/// The search on its way: what Soulseek has said so far.
///
/// slskd 0.26 only exposes finished responses, so while it searches the useful number is `peers` — the page shows
/// "N peers have answered so far" instead of pretending the list is about to fill in. On a slskd that does expose
/// responses mid-search, the same event carries them. `requestId` is generated by the page, because the final answer
/// (which carries the search id) has not returned yet.
#[derive(Debug, Clone, Serialize, Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub(super) struct LookupProgress {
    pub request_id: String,
    pub catalog: Option<CatalogDto>,
    pub suggestions: Vec<SuggestionDto>,
    pub hidden: u32,
    /// How many peers have answered so far: the one live number slskd 0.26 exposes while it searches.
    pub peers: u32,
    pub files: u32,
}

/// Asks Soulseek for the typed fields and returns what it answered, ranked. **Nothing is written**: no release exists
/// until a result is downloaded (P6).
///
/// The fields are sent apart because they mean different things: the artist and release title name the record, the
/// track (when given) narrows the search to one file. When a Discogs release is linked, its tracklist is what the
/// folders are judged against, and the results say which tracks each one holds.
#[expect(
    clippy::too_many_arguments,
    reason = "the three fields and the optional link are the search's whole contract"
)]
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn lookup_soulseek(
    app: State<'_, App>,
    engine: State<'_, Arc<AppEngine>>,
    discogs: State<'_, Arc<AppDiscogs>>,
    handle: AppHandle,
    request_id: String,
    artist: String,
    title: String,
    track: String,
    discogs_release: Option<u32>,
) -> Result<LookupDto, CommandError> {
    let words = [artist.trim(), title.trim(), track.trim()]
        .into_iter()
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if words.is_empty() {
        return Ok(empty_lookup());
    }
    let mode = if track.trim().is_empty() {
        domain::lookup::LookupMode::Release
    } else {
        domain::lookup::LookupMode::Track
    };
    let fallbacks = fallback_queries(&words);
    let link = match discogs_release {
        Some(id) => {
            let fetched = app
                .fetch_manual_release(&**discogs, DiscogsId(i64::from(id)))
                .await?;
            Some(match mode {
                domain::lookup::LookupMode::Track => CatalogLink::track(fetched, track.trim()),
                domain::lookup::LookupMode::Release => CatalogLink::release(fetched),
            })
        }
        None => None,
    };
    let found = app
        .lookup_with(
            &**engine,
            &words,
            mode,
            link.as_ref(),
            &fallbacks,
            |partial, tally| {
                let progress = LookupProgress {
                    request_id: request_id.clone(),
                    catalog: partial.catalog.as_ref().map(catalog_dto),
                    suggestions: partial
                        .suggestions
                        .iter()
                        .cloned()
                        .map(suggestion_dto)
                        .collect(),
                    hidden: partial.hidden,
                    peers: tally.peers,
                    files: tally.files,
                };
                if let Err(failure) = progress.emit(&handle) {
                    tracing::warn!(%failure, "could not send a lookup in progress to the webview");
                }
            },
        )
        .await
        .map_err(|error| match error {
            dss_core::lookup::LookupError::Engine(detail) => {
                CommandError::Unavailable { message: detail }
            }
            dss_core::lookup::LookupError::Search(error) => CommandError::Unavailable {
                message: error.to_string(),
            },
            dss_core::lookup::LookupError::Store(error) => CommandError::from(error),
        })?;
    let search_id = app.remember_lookup(found.clone());
    Ok(lookup_dto(search_id, &found))
}

/// Downloads one result of a search: the folder becomes an "Other" release and its tracks are queued from it.
/// `positions` picks tracks (the catalog's, when a release was linked); empty downloads everything the folder holds.
///
/// No Discogs call and no second Soulseek search: the answer the page showed is the one downloaded, so this returns
/// quickly and the page can launch another at once.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn download_suggestion(
    app: State<'_, App>,
    search_id: u32,
    rank: u32,
    positions: Option<Vec<String>>,
) -> Result<u32, CommandError> {
    let positions = positions.map(|positions| {
        positions
            .iter()
            .map(|position| Position::from(position.as_str()))
            .collect()
    });
    let id = app
        .download_suggestion(
            search_id,
            usize::try_from(rank).unwrap_or(usize::MAX),
            positions,
        )
        .await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}

/// The queries to retry with when Soulseek ignores the full one. The network blocks some phrases outright
/// ("Michael Jackson"), while the same words with the first letter wildcarded ("*ichael Jackson") or with that word
/// dropped ("Jackson") answer immediately. The user's words still judge the folders; only the sent text changes.
fn fallback_queries(words: &str) -> Vec<String> {
    let words = words.trim();
    let Some(first) = words.split_whitespace().next() else {
        return Vec::new();
    };
    let mut queries = Vec::with_capacity(2);
    let mut characters = first.chars();
    characters.next();
    let tail: String = characters.collect();
    if !tail.is_empty() {
        queries.push(format!("*{tail}{}", &words[first.len()..]));
    }
    let rest: Vec<&str> = words.split_whitespace().skip(1).collect();
    if !rest.is_empty() {
        queries.push(rest.join(" "));
    }
    queries.retain(|query| query.trim() != words);
    queries
}

fn empty_lookup() -> LookupDto {
    LookupDto {
        search_id: 0,
        query: String::new(),
        catalog: None,
        suggestions: Vec::new(),
        hidden: 0,
        peers: 0,
        files: 0,
    }
}

fn lookup_dto(search_id: u32, found: &domain::lookup::Lookup) -> LookupDto {
    LookupDto {
        search_id,
        query: found.query.clone(),
        catalog: found.catalog.as_ref().map(catalog_dto),
        suggestions: found
            .suggestions
            .iter()
            .cloned()
            .map(suggestion_dto)
            .collect(),
        hidden: found.hidden,
        peers: found.peers,
        files: found.files,
    }
}

fn catalog_dto(link: &CatalogLink) -> CatalogDto {
    CatalogDto {
        discogs: u32::try_from(link.release.discogs.0).unwrap_or(u32::MAX),
        artist: link.release.catalog.artist.clone(),
        title: link.release.catalog.title.clone(),
        year: link.release.catalog.year,
        label: link.release.catalog.label.clone(),
        catalog_number: link.release.catalog.catalog_number.clone(),
        format: link.release.catalog.format.clone(),
        thumb_url: link.release.catalog.thumb_url.clone(),
        tracks: link
            .tracks
            .iter()
            .map(|track| PickedTrackDto {
                position: track.position.0.clone(),
                title: track.title.clone(),
                duration_seconds: track
                    .duration
                    .map(|duration| u32::try_from(duration.as_secs()).unwrap_or(u32::MAX)),
            })
            .collect(),
    }
}

fn suggestion_dto(suggestion: domain::lookup::Suggestion) -> SuggestionDto {
    SuggestionDto {
        rank: u32::try_from(suggestion.rank).unwrap_or(u32::MAX),
        peer: suggestion.peer.0,
        directory: suggestion.directory.clone(),
        name: suggestion.name,
        tier: quality_tier_dto(suggestion.tier),
        check: match suggestion.verdict.check {
            domain::search::SourceCheck::Clean => SourceCheckDto::Clean,
            domain::search::SourceCheck::Unverified => SourceCheckDto::Unverified,
            domain::search::SourceCheck::Suspect => SourceCheckDto::Suspect,
        },
        files: u32::try_from(suggestion.files.len()).unwrap_or(u32::MAX),
        flagged_files: suggestion.verdict.flagged_files,
        covered: suggestion
            .covered
            .map(|covered| u32::try_from(covered).unwrap_or(u32::MAX)),
        coverage: suggestion.coverage.unwrap_or_default(),
        tracks: domain::lookup::tracklist_of(&suggestion.files)
            .into_iter()
            .map(|track| PickedTrackDto {
                position: track.position,
                title: track.title,
                duration_seconds: track.duration_secs,
            })
            .collect(),
    }
}

#[cfg(test)]
mod tests {
    use super::fallback_queries;

    #[test]
    fn a_blocked_phrase_is_retried_with_a_wildcard_then_without_its_first_word() {
        assert_eq!(
            fallback_queries("Michael Jackson Thriller"),
            vec!["*ichael Jackson Thriller", "Jackson Thriller"],
            "the documented workaround keeps the whole query, then drops the blocked word"
        );
        assert_eq!(fallback_queries("Thriller"), vec!["*hriller"]);
        assert_eq!(fallback_queries(""), Vec::<String>::new());
    }
}
