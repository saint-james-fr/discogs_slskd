//! Library tools over IPC (14.3): what duplicates exist, what a retag-and-rename pass would do, and running it.

use std::path::PathBuf;

use dss_core::App;
use dss_core::library::StdLibraryFs;
use dss_core::library::tools::{
    FiledTrack, Plan, album_folder, duplicates, filed_tracks, plan_for, rename_all,
};
use serde::Serialize;
use specta::Type;
use tauri::State;

use super::CommandError;

/// One duplicate group, as the settings page lists it.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct DuplicateDto {
    pub title: String,
    pub release: u32,
    /// How many files hold the track; more than one is the finding.
    pub copies: u32,
}

/// What a retag-and-rename pass would do, or did.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct RenameReportDto {
    pub would_move: u32,
    pub already_named: u32,
    /// The files that would move, so the page can show a few before anything happens.
    pub examples: Vec<String>,
    /// Set once a real pass ran: what actually moved, and what failed.
    pub moved: u32,
    pub failed: Vec<String>,
}

/// Duplicate copies in the library: two files for one track.
#[tauri::command]
#[specta::specta]
pub(super) async fn find_duplicates(
    app: State<'_, App>,
) -> Result<Vec<DuplicateDto>, CommandError> {
    let tracks = app.read(filed_tracks).await?;
    Ok(duplicates(&tracks)
        .into_iter()
        .map(|group| DuplicateDto {
            title: group.title,
            release: u32::try_from(group.release.0).unwrap_or(u32::MAX),
            copies: u32::try_from(group.files.len()).unwrap_or(u32::MAX),
        })
        .collect())
}

/// Plans the rename pass, and runs it when `apply` is set. The dry run is the default, so a caller has to ask for
/// files to move.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn retag_and_rename(
    app: State<'_, App>,
    apply: bool,
) -> Result<RenameReportDto, CommandError> {
    let tracks = app.read(filed_tracks).await?;
    Ok(report(&tracks, apply))
}

fn report(tracks: &[FiledTrack], apply: bool) -> RenameReportDto {
    let plans: Vec<(&FiledTrack, Plan)> = tracks
        .iter()
        .map(|track| (track, plan_for(track, &album_folder(track))))
        .collect();
    let would_move: Vec<&FiledTrack> = plans
        .iter()
        .filter(|(_, plan)| matches!(plan, Plan::Move { .. }))
        .map(|(track, _)| *track)
        .collect();
    let mut report = RenameReportDto {
        would_move: u32::try_from(would_move.len()).unwrap_or(u32::MAX),
        already_named: u32::try_from(tracks.len().saturating_sub(would_move.len()))
            .unwrap_or(u32::MAX),
        examples: would_move
            .iter()
            .take(5)
            .map(|track| track.path.display().to_string())
            .collect(),
        moved: 0,
        failed: Vec::new(),
    };
    if apply {
        let done = rename_all(&StdLibraryFs, &plans, false);
        report.moved = done.moved;
        report.failed = done.failed;
    }
    report
}

/// Rewrites every filed path from the old library root to the new one. The files are assumed already moved (the
/// user moved the folder); this only makes the store agree.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn repoint_library_root(
    app: State<'_, App>,
    from: String,
    to: String,
) -> Result<u32, CommandError> {
    let from = PathBuf::from(from);
    let to = PathBuf::from(to);
    Ok(app.repoint_library_root(&from, &to).await?)
}
