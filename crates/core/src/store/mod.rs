//! Opening the database. The only module that creates connections; everything else receives one.

mod migrations;
mod readers;
mod text_column;
mod writer;

use std::any::Any;
use std::path::Path;

use rusqlite::{Connection, OpenFlags};

pub use migrations::{LATEST_VERSION, migrate};
pub use readers::Readers;
pub(crate) use text_column::text_column;
pub use writer::{Writer, WriterError};

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error(transparent)]
    Sqlite(#[from] rusqlite::Error),
    #[error(
        "database schema version {found} is newer than this app knows ({known}); refusing to touch it"
    )]
    NewerSchema { found: i64, known: i64 },
    #[error("unexpected value {value:?} in {column}")]
    Corrupt { column: &'static str, value: String },
    #[error("value for {column} does not fit in a SQLite integer")]
    OutOfRange { column: &'static str },
    #[error("could not encode a stored value: {0}")]
    Encode(#[from] serde_json::Error),
    #[error(transparent)]
    Writer(#[from] WriterError),
    #[error("a read task stopped before answering")]
    ReaderLost,
    #[error("a query panicked: {0}")]
    ReadPanicked(String),
    #[error("unsupported path: {0}")]
    Unsupported(String),
}

/// `?,?,…` for an `IN` clause over `count` values. Callers bind the values positionally.
pub(crate) fn sql_placeholders(count: usize) -> String {
    vec!["?"; count].join(",")
}

/// Opens (or creates) the app database at `path` and brings its schema up to date.
pub fn open(path: &Path) -> Result<Connection, StoreError> {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::store is the one place connections are opened"
    )]
    let mut conn = Connection::open(path)?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    configure(&mut conn)?;
    Ok(conn)
}

/// A private in-memory database with the full schema, for tests and scratch runs.
pub fn open_in_memory() -> Result<Connection, StoreError> {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::store is the one place connections are opened"
    )]
    let mut conn = Connection::open_in_memory()?;
    configure(&mut conn)?;
    Ok(conn)
}

fn configure(conn: &mut Connection) -> Result<(), StoreError> {
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "busy_timeout", 5_000)?;
    migrate(conn)
}

fn panic_message(panic: &(dyn Any + Send)) -> String {
    panic
        .downcast_ref::<&str>()
        .map(|message| (*message).to_owned())
        .or_else(|| panic.downcast_ref::<String>().cloned())
        .unwrap_or_else(|| "non-string panic".to_owned())
}

/// Opens another `SQLite` database read-only. The one caller is the legacy import (M6), which must never write to
/// the app it is replacing; keeping the open here means the "only the store opens connections" rule still holds.
pub fn open_read_only(path: &Path) -> Result<Connection, StoreError> {
    #[expect(
        clippy::disallowed_methods,
        reason = "core::store is the one place connections are opened"
    )]
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    Ok(conn)
}

/// The schema version the file was written at, without opening it for writing.
pub fn schema_version(path: &Path) -> Result<i64, StoreError> {
    let conn = open_read_only(path)?;
    Ok(conn.pragma_query_value(None, "user_version", |row| row.get(0))?)
}

/// Copies the whole database into `dest` with `SQLite`'s own backup, which is safe while the app is writing:
/// `VACUUM INTO` reads a consistent snapshot, WAL and all, and leaves the source alone.
pub fn snapshot(path: &Path, dest: &Path) -> Result<(), StoreError> {
    let conn = open_read_only(path)?;
    let dest = dest
        .to_str()
        .ok_or_else(|| StoreError::Unsupported("a Unicode backup path".to_owned()))?;
    conn.execute("VACUUM INTO ?1", [dest])?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store(dir: &Path) -> std::path::PathBuf {
        let path = dir.join("app.db");
        let mut conn = open(&path).unwrap();
        migrate(&mut conn).unwrap();
        conn.execute_batch("CREATE TABLE scratch (x INTEGER); INSERT INTO scratch VALUES (42);")
            .unwrap();
        path
    }

    #[test]
    fn the_schema_version_is_read_without_writing() {
        let dir = tempfile::tempdir().unwrap();
        let path = store(dir.path());
        assert_eq!(schema_version(&path).unwrap(), LATEST_VERSION);
    }

    #[test]
    fn a_snapshot_copies_the_rows() {
        let dir = tempfile::tempdir().unwrap();
        let source = store(dir.path());
        let dest = dir.path().join("snapshot.db");

        snapshot(&source, &dest).unwrap();

        let copy = open_read_only(&dest).unwrap();
        let x: i64 = copy
            .query_row("SELECT x FROM scratch", [], |row| row.get(0))
            .unwrap();
        assert_eq!(x, 42);
        assert_eq!(schema_version(&dest).unwrap(), LATEST_VERSION);
    }

    #[test]
    fn a_snapshot_never_overwrites_its_destination() {
        let dir = tempfile::tempdir().unwrap();
        let source = store(dir.path());
        let dest = dir.path().join("snapshot.db");
        snapshot(&source, &dest).unwrap();
        assert!(snapshot(&source, &dest).is_err());
    }
}
