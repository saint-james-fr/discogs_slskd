//! Shared setup for the legacy-import tests: a real legacy database on disk, and a store to import it into.
//!
#![expect(
    clippy::expect_used,
    reason = "a fixture that cannot be built has nothing to assert; failing loudly is the point"
)]
#![expect(
    clippy::disallowed_methods,
    reason = "the legacy fixture is a real database file, which is what the import has to read"
)]
#![expect(
    unreachable_pub,
    reason = "the harness is a test module; its items are public to the test binary, not to a crate"
)]
#![expect(
    dead_code,
    reason = "each test binary includes the whole harness but uses only the part it is about"
)]
//!
//! The legacy database is a file, not `:memory:`, because the import runs on the store's writer thread and opens
//! it there — which is exactly what the migration does in the app. A shared in-memory handle would be a test-only
//! convenience that hides whether the real path works.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use dss_core::App;
use dss_core::clock::SystemClock;
use dss_core::legacy::{ImportOutcome, Imported, read_legacy};
use dss_core::release::{ListQuery, ReleaseSummary, list_releases};
use dss_core::secrets::SecretStore as _;
use dss_core::store::{Writer, open_in_memory};
use dss_testkit::MemorySecrets;
use rusqlite::Connection;

/// The legacy schema, exactly as today's app creates it.
const LEGACY_SCHEMA: &str = include_str!("../fixtures/legacy-schema.sql");

/// A legacy database file with the schema and no rows. Dropped (and deleted) with the guard.
pub struct LegacyDb {
    /// Held so the directory (and the database in it) outlives the guard.
    _dir: tempfile::TempDir,
    path: PathBuf,
}

impl LegacyDb {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().expect("a temp dir");
        let path = dir.path().join("app.db");
        let conn = Connection::open(&path).expect("a legacy database");
        conn.execute_batch(LEGACY_SCHEMA)
            .expect("the legacy schema");
        Self { _dir: dir, path }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Opens it for writing, to put rows in the way the old app would.
    pub fn write(&self) -> Connection {
        Connection::open(&self.path).expect("the legacy database")
    }

    /// Opens it read-only, as the migration does.
    pub fn read(&self) -> Connection {
        Connection::open_with_flags(
            &self.path,
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
        )
        .expect("the legacy database, read-only")
    }
}

/// One row the way the old app writes one, with the columns it actually fills.
pub fn insert_legacy_release(
    conn: &Connection,
    discogs: i64,
    artist: &str,
    title: &str,
    in_collection: i64,
    wantlist_at: Option<&str>,
    status: &str,
) {
    conn.execute(
        "INSERT INTO releases (
            release_id, catalog_number, artist, artist_normalized, title, label, format, released_year,
            date_added, in_collection, wantlist_added_at, status, created_at, updated_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?13)",
        rusqlite::params![
            discogs,
            "WARP123",
            artist,
            artist.to_lowercase(),
            title,
            "Warp Records",
            "Vinyl, LP, Album",
            2005,
            "2024-03-01T12:34:56.000Z",
            in_collection,
            wantlist_at,
            status,
            "2024-03-01T12:34:56.000Z",
        ],
    )
    .expect("a legacy release");
}

/// Sets the images the old app saved for a release, so a test can check they are carried over.
pub fn set_legacy_covers(conn: &Connection, discogs: i64, cover: &str, thumb: &str) {
    conn.execute(
        "UPDATE releases SET cover_url = ?1, thumb_url = ?2 WHERE release_id = ?3",
        rusqlite::params![cover, thumb, discogs],
    )
    .expect("legacy covers");
}

pub fn insert_library_file(conn: &Connection, discogs: i64, path: &str) {
    conn.execute(
        "INSERT INTO library_files (path, release_id) VALUES (?1, ?2)",
        rusqlite::params![path, discogs],
    )
    .expect("a legacy library file");
}

/// A store with an import already in it, plus the reads the tests assert through.
pub struct ImportHarness {
    runtime: tokio::runtime::Runtime,
    app: App,
    /// The same keychain stand-in the app holds, so a test can read what the import wrote.
    secret_store: Arc<MemorySecrets>,
}

impl ImportHarness {
    pub fn new() -> Self {
        let (writer, _thread) =
            Writer::spawn(open_in_memory().expect("a store")).expect("a writer");
        let secret_store = Arc::new(MemorySecrets::default());
        let app = App::new(
            writer,
            Arc::new(SystemClock),
            Arc::clone(&secret_store) as Arc<_>,
        );
        Self {
            runtime: tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .expect("a runtime"),
            app,
            secret_store,
        }
    }

    /// A read on the writer thread: the in-memory store has one connection, so this is where its rows are.
    fn query<T: Send + 'static>(
        &self,
        read: impl FnOnce(&Connection) -> Result<T, dss_core::store::StoreError> + Send + 'static,
    ) -> Result<T, dss_core::store::StoreError> {
        let app = self.app.clone();
        self.runtime.block_on(app.read(read))
    }

    /// Runs the import, opening the legacy database read-only inside the writer closure — the real shape.
    pub fn import(&mut self, legacy: &LegacyDb) -> Imported {
        let path = legacy.path().to_path_buf();
        self.runtime
            .block_on(self.app.import_legacy(&path))
            .expect("the import succeeded")
    }

    /// The whole `import_from`: releases, the `.env`'s secrets, then the account.
    pub fn import_from(&mut self, legacy: &LegacyDb) -> ImportOutcome {
        let path = legacy.path().to_path_buf();
        self.runtime
            .block_on(self.app.import_from(&path))
            .expect("the import succeeded")
    }

    /// Only the account half, for the tests that are about what it adopts.
    pub fn import_account(&mut self, legacy: &LegacyDb) {
        let path = legacy.path().to_path_buf();
        self.runtime
            .block_on(self.app.adopt_legacy_account(&path))
            .expect("the account was adopted");
    }

    /// Every release, through the list the Library page uses.
    pub fn rows(&self) -> Vec<ReleaseSummary> {
        self.list_page().rows
    }

    /// Moves the old `.env` secrets into this store's keychain stand-in.
    pub fn migrate_secrets(&mut self, body: &str) -> Vec<&'static str> {
        let app = self.app.clone();
        let body = body.to_owned();
        self.runtime
            .block_on(app.migrate_secrets(&body))
            .expect("the secrets moved")
    }

    /// A secret as the app would read it at use time.
    pub fn secret(&self, key: dss_core::secrets::SecretKey) -> Option<String> {
        self.secret_store.get(key).expect("a keychain read")
    }

    /// Puts a settings row in place first, for the "already configured here" cases.
    pub fn set_folder(&mut self, key: &str, value: &str) {
        let key = key.to_owned();
        let value = value.to_owned();
        self.query(move |conn| {
            conn.execute(
                "INSERT INTO settings (key, value) VALUES (?1, ?2)",
                rusqlite::params![key, value],
            )?;
            Ok(())
        })
        .expect("a settings write");
    }

    /// Puts a secret in place first, for the "already configured" case.
    pub fn set_secret(&mut self, key: dss_core::secrets::SecretKey, value: &str) {
        self.secret_store.set(key, value).expect("a keychain write");
    }

    /// The whole list page, so a test can tell "no rows" from "no total".
    pub fn list_page(&self) -> dss_core::release::ListPage {
        let query = ListQuery {
            limit: 500,
            ..ListQuery::default()
        };
        self.query(move |conn| list_releases(conn, &query))
            .expect("a page")
    }

    /// The tracks of the only release, as the release page reads them.
    pub fn tracks_of_first(&self) -> Vec<domain::Track> {
        let id = self.rows()[0].id;
        self.query(move |conn| dss_core::release::get_release(conn, id))
            .expect("a read")
            .expect("the release exists")
            .tracks
    }

    /// What the import queued for its tracklist fetches: the Discogs id each queued job will ask about.
    pub fn queued_fetches(&self) -> Vec<i64> {
        self.query(|conn| {
            let mut statement = conn.prepare(
                "SELECT r.discogs_id FROM jobs j JOIN releases r ON r.id = j.release_id
                 WHERE j.kind = 'fetch_release' ORDER BY r.discogs_id",
            )?;
            let rows = statement
                .query_map([], |row| row.get::<_, Option<i64>>(0))?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows.into_iter().flatten().collect())
        })
        .expect("the job queue is readable")
    }

    /// Applies a fetched release the way the fetch job does (`Input::ReleaseFetched` through `App::handle`), so a
    /// test can see what Discogs' real tracklist does to the tracks the import guessed.
    pub fn fetch_tracklist(&mut self, fetched: domain::FetchedRelease) {
        let id = self.rows()[0].id;
        self.runtime
            .block_on(self.app.handle(
                id,
                domain::Input::ReleaseFetched(Box::new(fetched)),
                dss_core::jobs::Origin::Background,
            ))
            .expect("the fetch was applied");
    }

    /// The settings the store holds, as raw key/value.
    pub fn settings(&self) -> std::collections::BTreeMap<String, String> {
        self.query(|conn| {
            let mut statement = conn.prepare("SELECT key, value FROM settings")?;
            let rows = statement
                .query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?
                .collect::<Result<Vec<_>, _>>()?;
            Ok(rows.into_iter().collect())
        })
        .expect("settings")
    }
}

/// The legacy reader on its own, for the test that checks it inspects without importing.
pub fn read(legacy: &LegacyDb) -> Vec<dss_core::legacy::LegacyRelease> {
    read_legacy(&legacy.read()).expect("a read")
}
