//! Manual search (P6): find a release Discogs knows by typed words, and keep the pick as an "Other" release.

use std::sync::Arc;

use domain::DiscogsId;
use dss_core::App;
use dss_core::manual::ManualError;
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;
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

/// A release outside the collection, so nothing else lists it: what an earlier manual search found.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct RecentManualDto {
    pub release: u32,
    pub artist: String,
    pub title: String,
    /// The words that found it, so the row reads as a search rather than a release.
    pub query: Option<String>,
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
            ManualError::Store(error) => Self::from(error),
            ManualError::Release(error) => Self::Internal {
                message: error.to_string(),
            },
        }
    }
}

/// Releases Discogs matches for these words, best first.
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

/// The other-releases the user has searched for, newest first: the page's "earlier searches".
#[tauri::command]
#[specta::specta]
pub(super) async fn recent_manual_searches(
    app: State<'_, App>,
) -> Result<Vec<RecentManualDto>, CommandError> {
    let rows = app
        .read(|conn| dss_core::release::recent_manual(conn, 20))
        .await?;
    Ok(rows
        .into_iter()
        .map(|row| RecentManualDto {
            release: u32::try_from(row.release.0).unwrap_or(u32::MAX),
            artist: row.artist,
            title: row.title,
            query: row.query,
        })
        .collect())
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

/// One suggestion, as the manual search page lists it: the peer's folder, what it holds, and how it ranks.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct SuggestionDto {
    pub rank: u32,
    pub peer: String,
    pub directory: String,
    /// The folder's own name (or the file's, in track mode), before any catalog named it.
    pub name: String,
    pub tier: String,
    pub check: String,
    /// How many files it holds, which is all the page can honestly say without a tracklist.
    pub files: u32,
    pub flagged_files: u32,
    /// Short against the folders that answered the same search. A guess, and said as one.
    pub incomplete: bool,
    pub free_slot: bool,
    /// The tracks a pick would make, so the page can show them before anything is written.
    pub tracks: Vec<PickedTrackDto>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct PickedTrackDto {
    pub position: String,
    pub title: String,
    pub duration_seconds: Option<u32>,
}

/// What a typed search found on Soulseek.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LookupDto {
    /// The words actually sent, whitespace collapsed.
    pub query: String,
    pub suggestions: Vec<SuggestionDto>,
    /// Answers hidden because their size contradicted their quality, so "nothing found" can say why.
    pub hidden: u32,
}

/// Asks Soulseek for the typed words and returns what it answered, ranked. **Nothing is written**: no release exists
/// until one is picked (P6).
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn lookup_soulseek(
    app: State<'_, App>,
    engine: State<'_, Arc<AppEngine>>,
    words: String,
    mode: String,
) -> Result<LookupDto, CommandError> {
    let mode = match mode.as_str() {
        "track" => domain::lookup::LookupMode::Track,
        "release" => domain::lookup::LookupMode::Release,
        other => {
            return Err(CommandError::Invalid {
                message: format!("unknown search mode {other:?}"),
            });
        }
    };
    let found = app
        .lookup(&**engine, &words, mode)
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
    Ok(LookupDto {
        query: found.query,
        hidden: found.hidden,
        suggestions: found
            .suggestions
            .into_iter()
            .map(|suggestion| SuggestionDto {
                rank: u32::try_from(suggestion.rank).unwrap_or(u32::MAX),
                peer: suggestion.peer.0,
                directory: suggestion.directory.clone(),
                name: suggestion.name,
                tier: tier_name(suggestion.tier).to_owned(),
                check: check_name(suggestion.verdict.check).to_owned(),
                files: u32::try_from(suggestion.files.len()).unwrap_or(u32::MAX),
                flagged_files: suggestion.verdict.flagged_files,
                incomplete: suggestion.incomplete,
                free_slot: suggestion.free_slot,
                tracks: domain::lookup::tracklist_of(&suggestion.files)
                    .into_iter()
                    .map(|track| PickedTrackDto {
                        position: track.position,
                        title: track.title,
                        duration_seconds: track.duration_secs,
                    })
                    .collect(),
            })
            .collect(),
    })
}

/// Picks one suggestion: it becomes an "Other" release whose tracklist is the folder's own files. No Discogs call,
/// so this works with Discogs disconnected (P6). Returns the release to open.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn pick_suggestion(
    app: State<'_, App>,
    engine: State<'_, Arc<AppEngine>>,
    words: String,
    mode: String,
    rank: u32,
) -> Result<u32, CommandError> {
    // The search runs again to pick from it, because a suggestion has no identity of its own: it is one answer to one
    // query. Cheap (a few seconds), and it means the page cannot pick from a stale list it invented.
    let lookup_mode = match mode.as_str() {
        "track" => domain::lookup::LookupMode::Track,
        _ => domain::lookup::LookupMode::Release,
    };
    let found = app
        .lookup(&**engine, &words, lookup_mode)
        .await
        .map_err(|error| CommandError::Unavailable {
            message: error.to_string(),
        })?;
    let at = usize::try_from(rank).unwrap_or(usize::MAX);
    let suggestion = found
        .suggestions
        .into_iter()
        .find(|suggestion| suggestion.rank == at)
        .ok_or_else(|| CommandError::Invalid {
            message: "That result is no longer offered; search again.".to_owned(),
        })?;
    let tracks = domain::lookup::tracklist_of(&suggestion.files);
    let id = app.pick_suggestion(&suggestion, tracks).await?;
    Ok(u32::try_from(id.0).unwrap_or(u32::MAX))
}

const fn tier_name(tier: domain::QualityTier) -> &'static str {
    match tier {
        domain::QualityTier::Flac => "flac",
        domain::QualityTier::Wav => "wav",
        domain::QualityTier::Alac => "alac",
        domain::QualityTier::Mp3High => "mp3_high",
        domain::QualityTier::Mp3Low => "mp3_low",
        domain::QualityTier::Other => "other",
    }
}

const fn check_name(check: domain::search::SourceCheck) -> &'static str {
    match check {
        domain::search::SourceCheck::Clean => "clean",
        domain::search::SourceCheck::Unverified => "unverified",
        domain::search::SourceCheck::Suspect => "suspect",
    }
}
