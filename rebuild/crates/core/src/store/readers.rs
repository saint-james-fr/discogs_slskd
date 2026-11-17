use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use rusqlite::{Connection, OpenFlags};

use super::StoreError;

/// Read-only connections for queries, so UI reads never queue behind writes (WAL lets them run side by side).
/// Connections are opened on demand and kept for reuse.
#[derive(Debug)]
pub struct Readers {
    path: PathBuf,
    idle: Mutex<Vec<Connection>>,
}

impl Readers {
    pub fn new(path: &Path) -> Arc<Self> {
        Arc::new(Self {
            path: path.to_owned(),
            idle: Mutex::new(Vec::new()),
        })
    }

    /// Runs `query` on a blocking thread with a read-only connection.
    pub async fn read<T, F>(self: &Arc<Self>, query: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, StoreError> + Send + 'static,
    {
        let readers = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            let conn = match readers.take() {
                Some(conn) => conn,
                None => readers.open()?,
            };
            let result = query(&conn);
            readers.give_back(conn);
            result
        })
        .await
        .map_err(|_| StoreError::ReaderLost)?
    }

    fn take(&self) -> Option<Connection> {
        self.idle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .pop()
    }

    fn give_back(&self, conn: Connection) {
        self.idle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .push(conn);
    }

    fn open(&self) -> Result<Connection, StoreError> {
        #[expect(
            clippy::disallowed_methods,
            reason = "core::store is the one place connections are opened"
        )]
        let conn = Connection::open_with_flags(
            &self.path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.pragma_update(None, "busy_timeout", 5_000)?;
        Ok(conn)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open;

    #[tokio::test]
    async fn readers_see_committed_writes_and_cannot_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("app.db");
        let writer = open(&path).unwrap();
        writer
            .execute("INSERT INTO settings (key, value) VALUES ('k', 'v')", [])
            .unwrap();
        let readers = Readers::new(&path);

        let value: String = readers
            .read(|conn| Ok(conn.query_row("SELECT value FROM settings", [], |row| row.get(0))?))
            .await
            .unwrap();
        assert_eq!(value, "v");

        let write = readers
            .read(|conn| Ok(conn.execute("DELETE FROM settings", [])?))
            .await;
        assert!(write.is_err());
    }
}
