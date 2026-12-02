//! The library reports: what a pass found, one markdown for a person and one JSON for a tool, one pair per run.
//!
//! Both kinds — the health scan and the cleanup plan — land in `<data>/reports/<kind>-<ms>.md|json`, so Past reports
//! is one folder rather than a file per tool. The JSON is output only: nothing here reads it back.

use std::path::{Path, PathBuf};

use dss_runtime::Paths;
use serde::Serialize;
use specta::Type;

use crate::{Api, CommandError};

/// Where the two halves of one run landed.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportPathsDto {
    pub markdown: String,
    pub json: String,
}

/// The two kinds of report, and the only ids the save command accepts.
const KINDS: [&str; 3] = ["cleanup", "health", "maintenance"];

/// Where reports accumulate: `<data>/reports/<kind>-<ms>.md|json`.
async fn reports_dir(paths: &Paths) -> Result<PathBuf, CommandError> {
    let dir = paths.data_dir().join("reports");
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("creating {}: {error}", dir.display()),
        })?;
    Ok(dir)
}

/// Accepts only `maintenance-<ms>.json` under the data reports directory.
pub(crate) async fn resolve_maintenance_json_path<D, S, C>(
    api: &Api<D, S, C>,
    json_path: &str,
) -> Result<PathBuf, CommandError> {
    let dir = reports_dir(&api.paths).await?;
    let given = PathBuf::from(json_path);
    let file_name =
        given
            .file_name()
            .and_then(|name| name.to_str())
            .ok_or(CommandError::Invalid {
                message: "maintenance report path has no file name".into(),
            })?;
    maintenance_json_basename(file_name)?;
    let resolved = dir.join(file_name);
    if !tokio::fs::try_exists(&resolved).await.unwrap_or(false) {
        return Err(CommandError::Invalid {
            message: "that maintenance report is not on disk".into(),
        });
    }
    if given.is_absolute() {
        let abs_resolved = resolved
            .canonicalize()
            .map_err(|error| CommandError::Internal {
                message: format!("resolving {}: {error}", resolved.display()),
            })?;
        let abs_given = given
            .canonicalize()
            .map_err(|error| CommandError::Internal {
                message: format!("resolving {}: {error}", given.display()),
            })?;
        if abs_resolved != abs_given {
            return Err(CommandError::Invalid {
                message: "maintenance apply only accepts reports under the data folder".into(),
            });
        }
        return Ok(abs_resolved);
    }
    Ok(resolved)
}

fn maintenance_json_basename(file_name: &str) -> Result<(), CommandError> {
    let Some(("maintenance", _)) = report_id(Path::new(file_name), "json") else {
        return Err(CommandError::Invalid {
            message: "that path is not a maintenance report".into(),
        });
    };
    Ok(())
}

/// `(kind, at)` from `<kind>-<ms>.<ext>`. Anything else in the folder is not ours, and is ignored.
fn report_id<'a>(path: &'a Path, extension: &str) -> Option<(&'a str, i64)> {
    if path.extension()?.to_str()? != extension {
        return None;
    }
    let (kind, at) = path.file_stem()?.to_str()?.split_once('-')?;
    if !KINDS.contains(&kind) {
        return None;
    }
    Some((kind, at.parse().ok()?))
}

/// Writes one run's pair and says where they landed. It is the only writer of the reports folder, so a run's two
/// files always share a timestamp and a name.
pub(crate) async fn write_report_pair(
    paths: &Paths,
    kind: &str,
    at: i64,
    markdown: String,
    json: String,
) -> Result<ReportPathsDto, CommandError> {
    let dir = reports_dir(paths).await?;
    let markdown_path = dir.join(format!("{kind}-{at}.md"));
    let json_path = dir.join(format!("{kind}-{at}.json"));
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

/// Writes the health report the page just built. The page builds both strings from the scan it is showing, so the
/// report is what the user sees (including the rows a fix removed) rather than a second, staler scan.
pub async fn save_library_report<D, S, C>(
    api: &Api<D, S, C>,
    markdown: String,
    json: String,
) -> Result<ReportPathsDto, CommandError> {
    let at = api.app.clock().now().0;
    write_report_pair(&api.paths, "health", at, markdown, json).await
}

/// One run's two files, as the Past reports list shows them.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ReportFileDto {
    /// `<kind>-<ms>`: the file's stem, checked before the save command uses it.
    pub id: String,
    /// `cleanup` or `health`.
    pub kind: String,
    /// Milliseconds since the epoch, for the list's date.
    pub at: f64,
    pub markdown: String,
    pub json: String,
    pub markdown_bytes: u32,
    pub json_bytes: u32,
}

/// Every report on disk, newest first.
#[expect(
    clippy::cast_precision_loss,
    reason = "milliseconds since 1970 stay exact in an f64 until the year 287 396"
)]
pub async fn list_library_reports<D, S, C>(
    api: &Api<D, S, C>,
) -> Result<Vec<ReportFileDto>, CommandError> {
    let dir = reports_dir(&api.paths).await?;
    let mut reports = Vec::new();
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", dir.display()),
        })?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?
    {
        let path = entry.path();
        let Some((kind, at)) = report_id(&path, "md") else {
            continue;
        };
        let json = dir.join(format!("{kind}-{at}.json"));
        // A half-written pair cannot be saved or read, so a run with no JSON is not listed.
        if !tokio::fs::try_exists(&json).await.unwrap_or(false) {
            continue;
        }
        let size = async |path: &Path| tokio::fs::metadata(path).await.map_or(0, |meta| meta.len());
        reports.push(ReportFileDto {
            id: format!("{kind}-{at}"),
            kind: kind.to_owned(),
            at: at as f64,
            markdown: path.to_string_lossy().into_owned(),
            json: json.to_string_lossy().into_owned(),
            markdown_bytes: u32::try_from(size(&path).await).unwrap_or(u32::MAX),
            json_bytes: u32::try_from(size(&json).await).unwrap_or(u32::MAX),
        });
    }
    reports.sort_by(|left, right| {
        right
            .at
            .partial_cmp(&left.at)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(reports)
}

/// Deletes every report, both kinds and both formats, and says how many runs that was.
pub async fn clear_library_reports<D, S, C>(api: &Api<D, S, C>) -> Result<u32, CommandError> {
    let dir = reports_dir(&api.paths).await?;
    let mut runs = 0_u32;
    let mut entries = tokio::fs::read_dir(&dir)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", dir.display()),
        })?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?
    {
        let path = entry.path();
        let markdown = report_id(&path, "md").is_some();
        let json = report_id(&path, "json").is_some();
        if !markdown && !json {
            continue;
        }
        tokio::fs::remove_file(&path)
            .await
            .map_err(|error| CommandError::Internal {
                message: format!("removing {}: {error}", path.display()),
            })?;
        if markdown {
            runs = runs.saturating_add(1);
        }
    }
    Ok(runs)
}

/// Copies one report to where the user chose to save it. The source is built from the report's own id, which must
/// parse as one of ours, so the page cannot aim this at a file outside the reports folder.
pub async fn save_report_copy<D, S, C>(
    api: &Api<D, S, C>,
    id: String,
    format: String,
    destination: String,
) -> Result<String, CommandError> {
    let extension = match format.as_str() {
        "md" => "md",
        "json" => "json",
        other => {
            return Err(CommandError::Invalid {
                message: format!("unknown report format: {other}"),
            });
        }
    };
    if report_id(Path::new(&format!("{id}.{extension}")), extension).is_none() {
        return Err(CommandError::Invalid {
            message: "that report id is not one of ours".to_owned(),
        });
    }
    let source = reports_dir(&api.paths)
        .await?
        .join(format!("{id}.{extension}"));
    if !tokio::fs::try_exists(&source).await.unwrap_or(false) {
        return Err(CommandError::Invalid {
            message: "that report is no longer there".to_owned(),
        });
    }
    let destination = PathBuf::from(destination);
    if let Some(parent) = destination.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|error| CommandError::Internal {
                message: format!("creating {}: {error}", parent.display()),
            })?;
    }
    tokio::fs::copy(&source, &destination)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("copying to {}: {error}", destination.display()),
        })?;
    Ok(destination.to_string_lossy().into_owned())
}

/// Reads a report file the UI can open in the browser (session-gated over HTTP).
pub async fn read_library_report<D, S, C>(
    api: &Api<D, S, C>,
    id: String,
    format: String,
) -> Result<String, CommandError> {
    let extension = match format.as_str() {
        "md" => "md",
        "json" => "json",
        other => {
            return Err(CommandError::Invalid {
                message: format!("unknown report format: {other}"),
            });
        }
    };
    if report_id(Path::new(&format!("{id}.{extension}")), extension).is_none() {
        return Err(CommandError::Invalid {
            message: "that report id is not one of ours".to_owned(),
        });
    }
    let source = reports_dir(&api.paths)
        .await?
        .join(format!("{id}.{extension}"));
    tokio::fs::read_to_string(&source)
        .await
        .map_err(|error| CommandError::Internal {
            message: format!("reading {}: {error}", source.display()),
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::CommandError;

    #[test]
    fn maintenance_json_basename_accepts_only_maintenance_reports() {
        assert!(maintenance_json_basename("maintenance-1700000000000.json").is_ok());
        assert!(matches!(
            maintenance_json_basename("health-1.json"),
            Err(CommandError::Invalid { .. })
        ));
        assert!(matches!(
            maintenance_json_basename("cleanup-1.json"),
            Err(CommandError::Invalid { .. })
        ));
        assert!(matches!(
            maintenance_json_basename("maintenance-evil.json"),
            Err(CommandError::Invalid { .. })
        ));
    }
}
