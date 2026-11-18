//! The ⌘K palette's data (P7): releases and tracks found by the same words.

use dss_core::App;
use dss_core::release::Hit;
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;

/// One palette row. The `kind` tag is how the overlay tells a release from a track without a second field.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(super) enum PaletteHitDto {
    Release {
        release: u32,
        artist: String,
        title: String,
        status: String,
    },
    Track {
        release: u32,
        artist: String,
        title: String,
        position: String,
        track: String,
    },
}

/// Releases and tracks matching the typed words, best first.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn palette_hits(
    app: State<'_, App>,
    text: String,
    limit: Option<u32>,
) -> Result<Vec<PaletteHitDto>, CommandError> {
    let limit = limit.unwrap_or(12);
    let hits = app
        .read(move |conn| dss_core::release::palette(conn, &text, limit))
        .await?;
    Ok(hits
        .into_iter()
        .map(|hit| match hit {
            Hit::Release {
                release,
                artist,
                title,
                status,
            } => PaletteHitDto::Release {
                release: u32::try_from(release.0).unwrap_or(u32::MAX),
                artist,
                title,
                status: status_key(status).to_owned(),
            },
            Hit::Track {
                release,
                artist,
                title,
                position,
                track,
            } => PaletteHitDto::Track {
                release: u32::try_from(release.0).unwrap_or(u32::MAX),
                artist,
                title,
                position,
                track,
            },
        })
        .collect())
}

/// The status as the page's label map spells it, so the overlay reuses the same words as the library.
const fn status_key(status: domain::ReleaseStatus) -> &'static str {
    match status {
        domain::ReleaseStatus::NoTracks => "no_tracks",
        domain::ReleaseStatus::NothingWanted => "nothing_wanted",
        domain::ReleaseStatus::Complete => "complete",
        domain::ReleaseStatus::Transferring => "transferring",
        domain::ReleaseStatus::CandidatesFound => "candidates_found",
        domain::ReleaseStatus::Hunting => "hunting",
        domain::ReleaseStatus::NotHunted => "not_hunted",
    }
}
