//! The library report: what the health scan found, written once for a person and once for a tool.
//!
//! The page builds both strings from the scan it is showing, so the report is what the user sees (including the rows
//! a fix removed) rather than a second, staler scan. The command only writes them beside the app's other output.

use crate::{Api, CommandError};
use serde::Serialize;
use specta::Type;

/// Where the two halves landed. The page shows them so the user knows what to open.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportPathsDto {
    pub markdown: String,
    pub json: String,
}

/// Writes the library report the page just built. Both files live beside the app's other output, never in the music
/// tree, and the JSON is output only: nothing here reads it back.
pub async fn save_library_report<D, S, C>(
    api: &Api<D, S, C>,
    markdown: String,
    json: String,
) -> Result<ReportPathsDto, CommandError> {
    let paths = &api.paths;
    let markdown_path = paths.data_dir().join("library-report.md");
    let json_path = paths.data_dir().join("library-report.json");
    tokio::fs::write(&markdown_path, markdown)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("writing {}: {error}", markdown_path.display()),
        })?;
    tokio::fs::write(&json_path, json)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("writing {}: {error}", json_path.display()),
        })?;
    Ok(ReportPathsDto {
        markdown: markdown_path.to_string_lossy().into_owned(),
        json: json_path.to_string_lossy().into_owned(),
    })
}
