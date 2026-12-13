use rusqlite::Connection;

use super::StoreError;

/// Append-only. A shipped migration is never edited; a change is a new file.
const MIGRATIONS: &[&str] = &[
    include_str!("migrations/0001_init.sql"),
    include_str!("migrations/0002_jobs.sql"),
    include_str!("migrations/0003_sources.sql"),
    include_str!("migrations/0004_source_rejected.sql"),
    include_str!("migrations/0005_peer_memory.sql"),
    include_str!("migrations/0006_library_path.sql"),
    include_str!("migrations/0007_track_hunt.sql"),
    include_str!("migrations/0008_track_retry.sql"),
    include_str!("migrations/0009_track_path.sql"),
    include_str!("migrations/0010_peer_reputation.sql"),
    include_str!("migrations/0011_transfer_samples.sql"),
    include_str!("migrations/0012_release_styles.sql"),
    include_str!("migrations/0013_track_tagged.sql"),
    include_str!("migrations/0014_release_skip.sql"),
    include_str!("migrations/0015_download_intent.sql"),
    include_str!("migrations/0016_download_intent_backfill.sql"),
    include_str!("migrations/0017_transfer_remote_path.sql"),
    include_str!("migrations/0018_job_attempt.sql"),
    include_str!("migrations/0019_job_failures.sql"),
    include_str!("migrations/0020_failed_job_retention.sql"),
    include_str!("migrations/0021_backfill_library_path.sql"),
    include_str!("migrations/0022_jobs_failed_searches.sql"),
    include_str!("migrations/0023_release_last_filed.sql"),
    include_str!("migrations/0024_transfers_file_unusable.sql"),
];

#[expect(clippy::cast_possible_wrap, reason = "a few dozen migrations at most")]
pub const LATEST_VERSION: i64 = MIGRATIONS.len() as i64;

/// Applies every migration newer than the database's `user_version`, each in its own transaction.
pub fn migrate(conn: &mut Connection) -> Result<(), StoreError> {
    apply(conn, MIGRATIONS)
}

fn apply(conn: &mut Connection, migrations: &[&str]) -> Result<(), StoreError> {
    let known = i64::try_from(migrations.len()).unwrap_or(i64::MAX);
    let found: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if found > known {
        return Err(StoreError::NewerSchema { found, known });
    }
    for (version, sql) in (1..)
        .zip(migrations)
        .skip(usize::try_from(found).unwrap_or(0))
    {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open_in_memory;

    fn version(conn: &Connection) -> i64 {
        conn.pragma_query_value(None, "user_version", |row| row.get(0))
            .unwrap()
    }

    /// The whole schema in one reviewable file: `src/store/snapshots/`. Accept a change with
    /// `INSTA_UPDATE=always just test schema` after adding a migration.
    #[test]
    fn schema() {
        let conn = open_in_memory().unwrap();
        let mut statement = conn
            .prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite_%' ORDER BY type, name")
            .unwrap();
        let schema: Vec<String> = statement
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        insta::assert_snapshot!(schema.join(";\n\n"));
        assert_eq!(version(&conn), LATEST_VERSION);
    }

    #[test]
    fn migrating_twice_changes_nothing() {
        let mut conn = open_in_memory().unwrap();
        migrate(&mut conn).unwrap();
        assert_eq!(version(&conn), LATEST_VERSION);
    }

    #[test]
    fn a_newer_database_is_refused() {
        let mut conn = open_in_memory().unwrap();
        conn.pragma_update(None, "user_version", LATEST_VERSION + 1)
            .unwrap();
        assert!(matches!(
            migrate(&mut conn),
            Err(StoreError::NewerSchema { .. })
        ));
    }

    #[test]
    fn a_failing_migration_leaves_the_previous_version() {
        let mut conn = open_in_memory().unwrap();
        let mut broken = MIGRATIONS.to_vec();
        broken.push("CREATE TABLE half_done (id INTEGER); SELECT * FROM no_such_table;");
        assert!(apply(&mut conn, &broken).is_err());
        assert_eq!(version(&conn), LATEST_VERSION);
        let leaked: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_schema WHERE name = 'half_done'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(leaked, 0);
    }

    #[test]
    fn backfill_sets_library_path_from_filed_track_parents() {
        let conn = open_in_memory().unwrap();
        conn.execute(
            "INSERT INTO releases (id, artist, title, genres, styles, scope, tracklist_fetched, hunt,
                 track_count, wanted_count, filed_count, wanted_missing_count, active_transfer_count,
                 source_count, status, library_path)
             VALUES (1, 'Artist', 'Album', '[]', '[]', 'collection', 1, 'not_hunted',
                 1, 1, 1, 0, 0, 0, 'complete', NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO tracks (release_id, position, ordinal, title, wanted, outcome, filed_file_id, filed_path)
             VALUES (1, 'A1', 0, 'Track', 1, 'filed', 1, '/library/Artist - Album/Track.flac')",
            [],
        )
        .unwrap();
        conn.execute_batch(include_str!("migrations/0021_backfill_library_path.sql"))
            .unwrap();
        let path: String = conn
            .query_row(
                "SELECT library_path FROM releases WHERE id = 1",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(path, "/library/Artist - Album");
    }
}
