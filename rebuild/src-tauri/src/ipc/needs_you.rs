//! Needs you: what asks for a person, and nothing that the app is still handling (stories 11.1, 11.2, 12.2).

use dss_core::App;
use dss_core::release::{NeedsYouEntry, needs_you, needs_you_counts};
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;

/// One lane entry: the release, why it is here, and the track when the reason is about one.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct LaneDto {
    /// One of the seven lane names: `cant_file`, `contested`, `incomplete_album`, `out_of_retries`,
    /// `search_stopped`, `under_your_floor`, `not_found_yet`.
    pub lane: &'static str,
    pub track: Option<String>,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct NeedsYouRow {
    pub release: u32,
    pub artist: String,
    pub title: String,
    /// Discogs' thumbnail, so a lane row draws the same cover as the library's rows.
    pub thumb_url: Option<String>,
    /// Milliseconds since the epoch, for the informational "No source" lane.
    pub last_searched_at: Option<f64>,
    pub lanes: Vec<LaneDto>,
}

/// The badge counts and the lanes, from one read of the same entries. One count per lane, and the badge.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct NeedsYouView {
    pub rows: Vec<NeedsYouRow>,
    /// Counts toward the sidebar badge: a decision waits.
    pub badge: u32,
    pub cant_file: u32,
    pub contested: u32,
    pub incomplete_album: u32,
    pub out_of_retries: u32,
    pub search_stopped: u32,
    pub under_your_floor: u32,
    pub unverified: u32,
    /// Information only: listed, but the app keeps hunting.
    pub not_found_yet: u32,
}

impl NeedsYouRow {
    #[expect(
        clippy::cast_precision_loss,
        reason = "milliseconds since 1970 stay exact in an f64 until the year 287396"
    )]
    fn of(entry: NeedsYouEntry) -> Self {
        Self {
            release: u32::try_from(entry.release.0).unwrap_or(u32::MAX),
            artist: entry.artist,
            title: entry.title,
            thumb_url: entry.thumb_url,
            last_searched_at: entry.last_searched_at.map(|at| at.0 as f64),
            lanes: entry
                .lanes
                .into_iter()
                .map(|lane| LaneDto {
                    lane: lane_name(lane.lane),
                    track: lane.track.map(|position| position.0),
                })
                .collect(),
        }
    }
}

/// The lane as the page names it. Exhaustive, so a new lane fails to compile until the page can show it.
const fn lane_name(lane: domain::Lane) -> &'static str {
    match lane {
        domain::Lane::CantFile => "cant_file",
        domain::Lane::Contested => "contested",
        domain::Lane::IncompleteAlbum => "incomplete_album",
        domain::Lane::OutOfRetries => "out_of_retries",
        domain::Lane::SearchStopped => "search_stopped",
        domain::Lane::UnderYourFloor => "under_your_floor",
        domain::Lane::Unverified => "unverified",
        domain::Lane::NotFoundYet => "not_found_yet",
    }
}

/// Everything that asks for a person.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_needs_you(app: State<'_, App>) -> Result<NeedsYouView, CommandError> {
    let entries = app.read(needs_you).await?;
    let counted = needs_you_counts(&entries);
    Ok(NeedsYouView {
        rows: entries.into_iter().map(NeedsYouRow::of).collect(),
        badge: counted.badge,
        cant_file: counted.cant_file,
        contested: counted.contested,
        incomplete_album: counted.incomplete_album,
        out_of_retries: counted.out_of_retries,
        search_stopped: counted.search_stopped,
        under_your_floor: counted.under_your_floor,
        unverified: counted.unverified,
        not_found_yet: counted.not_found_yet,
    })
}
