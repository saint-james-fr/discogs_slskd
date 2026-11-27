//! The delete log: every library file the cleanup pass or the health page removed, so another app can drop it too.
//!
//! A deleted file breaks every reference held elsewhere exactly like a rename does. The cleanup report is rewritten
//! each run, so this log is append-only and survives: a row per deletion, written after the file is gone.

use std::path::{Path, PathBuf};

use super::fs::write_text_file;

/// The file name, inside the app's data directory, beside `library-cleanup-report.md` and the rename log.
pub const FILE: &str = "library-deletes.tsv";

const HEADER: &str = "at\tpath\n";

/// One recorded deletion.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeleteRow {
    pub at: i64,
    pub path: PathBuf,
}

impl DeleteRow {
    #[must_use]
    pub fn to_line(&self) -> String {
        let clean = self
            .path
            .to_string_lossy()
            .replace('\t', "\\t")
            .replace('\n', "\\n");
        format!("{}\t{}\n", self.at, clean)
    }
}

/// Appends `rows` to the log at `path`, creating it with a header first. Never truncates.
pub fn append(path: &Path, rows: &[DeleteRow], now: i64) -> Result<u32, std::io::Error> {
    if rows.is_empty() {
        return Ok(0);
    }
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let mut text = String::with_capacity(existing.len() + rows.len() * 64);
    text.push_str(&existing);
    if existing.is_empty() {
        text.push_str(HEADER);
    }
    if !text.ends_with('\n') {
        text.push('\n');
    }
    for row in rows {
        let row = if row.at == 0 {
            DeleteRow {
                at: now,
                path: row.path.clone(),
            }
        } else {
            row.clone()
        };
        text.push_str(&row.to_line());
    }
    write_text_file(path, &text).map_err(std::io::Error::other)?;
    Ok(u32::try_from(rows.len()).unwrap_or(u32::MAX))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(path: &str) -> DeleteRow {
        DeleteRow {
            at: 1_700_000_000_000,
            path: PathBuf::from(path),
        }
    }

    #[test]
    fn the_first_write_creates_a_header_and_a_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        append(&path, &[row("/lib/extra.flac")], 0).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(HEADER), "{text}");
        assert!(text.contains("/lib/extra.flac"), "{text}");
    }

    #[test]
    fn a_second_pass_appends() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        append(&path, &[row("/lib/a.flac")], 0).unwrap();
        append(&path, &[row("/lib/b.flac")], 0).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("a.flac") && text.contains("b.flac"), "{text}");
        assert_eq!(text.matches(HEADER).count(), 1, "one header only: {text}");
    }

    #[test]
    fn nothing_deleted_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        append(&path, &[], 0).unwrap();
        assert!(!path.exists());
    }
}
