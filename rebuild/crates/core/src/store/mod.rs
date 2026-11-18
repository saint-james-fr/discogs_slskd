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
