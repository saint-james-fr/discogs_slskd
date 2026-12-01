//! The rename log: every path the pass moved, so another app can be told where a file went.
//!
//! Renaming is the one change the pass makes that moves a path. Tags travel inside the file, so a player keeps
//! resolving it; a rename breaks every reference held elsewhere — Rekordbox's database, a playlist, a cue sheet.
//!
//! The dry-run report is rewritten each run, so it cannot carry history. This log is append-only: a row is added
//! after each pass and never removed, which is what makes it usable to reconcile an external database later.

use std::path::{Path, PathBuf};

use super::fs::write_text_file;

/// The file name, inside the app's data directory, beside `library-cleanup-report.md`.
pub const FILE: &str = "library-renames.tsv";

/// The header row. Written once, when the file is created.
const HEADER: &str = "at\tfrom\tto\n";

/// One recorded move, as it is written.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RenameRow {
    /// Milliseconds since the epoch, the same unit the store uses.
    pub at: i64,
    pub from: PathBuf,
    pub to: PathBuf,
}

impl RenameRow {
    /// The TSV line, tab-separated. Tabs and newlines inside a path would break the format, so they are escaped the
    /// way a shell would: a path with one is rare on any filesystem the app files into, but a broken log is worse.
    #[must_use]
    pub fn to_line(&self) -> String {
        let clean = |path: &Path| {
            path.to_string_lossy()
                .replace('\t', "\\t")
                .replace('\n', "\\n")
        };
        format!("{}\t{}\t{}\n", self.at, clean(&self.from), clean(&self.to))
    }
}

/// Appends `rows` to the log at `path`, creating it with a header first.
///
/// Append, never truncate: the log's whole value is that it accumulates across runs. An empty `rows` writes nothing,
/// not even the header, so a pass that moved no files leaves no trace.
pub fn append(path: &Path, rows: &[RenameRow], now: i64) -> Result<u32, std::io::Error> {
    if rows.is_empty() {
        return Ok(0);
    }
    let existing = std::fs::read_to_string(path).unwrap_or_default();
    let mut text = String::with_capacity(existing.len() + rows.len() * 96);
    text.push_str(&existing);
    if existing.is_empty() {
        text.push_str(HEADER);
    }
    // A previous write may have ended without its newline if the process died mid-line; a row appended to that would
    // merge two records into one.
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    for row in rows {
        let row = if row.at == 0 {
            RenameRow {
                at: now,
                from: row.from.clone(),
                to: row.to.clone(),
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
    #![expect(
        clippy::disallowed_methods,
        reason = "the test writes a real file, because appending to it is what is under test"
    )]

    use super::*;

    fn row(from: &str, to: &str) -> RenameRow {
        RenameRow {
            at: 1_700_000_000_000,
            from: PathBuf::from(from),
            to: PathBuf::from(to),
        }
    }

    #[test]
    fn the_first_write_creates_a_header_and_a_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);

        append(&path, &[row("/lib/a.mp3", "/lib/A.flac")], 0).unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.starts_with(HEADER), "{text}");
        assert!(text.contains("/lib/a.mp3\t/lib/A.flac"), "{text}");
    }

    #[test]
    fn a_second_pass_appends_rather_than_truncating() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);

        append(&path, &[row("/lib/one.mp3", "/lib/One.flac")], 0).unwrap();
        append(&path, &[row("/lib/two.mp3", "/lib/Two.flac")], 0).unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("one.mp3"), "the first run survives: {text}");
        assert!(text.contains("two.mp3"), "the second was added: {text}");
        assert_eq!(text.matches(HEADER).count(), 1, "one header only: {text}");
    }

    #[test]
    fn a_path_with_a_tab_does_not_break_the_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);

        append(&path, &[row("/lib/odd\tname.mp3", "/lib/odd.flac")], 0).unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        let data: Vec<&str> = text.lines().filter(|l| !l.is_empty()).collect();
        assert_eq!(data.len(), 2, "header and one row: {text}");
        assert_eq!(
            data[1].split('\t').count(),
            3,
            "still three columns: {text}"
        );
    }

    #[test]
    fn a_pass_that_moved_nothing_writes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);

        append(&path, &[], 0).unwrap();

        assert!(!path.exists(), "no empty log with a bare header");
    }

    #[test]
    fn a_half_written_previous_line_does_not_swallow_the_next_row() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE);
        std::fs::write(&path, "at\tfrom\tto\n1\t/lib/x").unwrap();

        append(&path, &[row("/lib/y.mp3", "/lib/Y.flac")], 0).unwrap();

        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\n1700000000000\t/lib/y.mp3"), "{text}");
    }
}
