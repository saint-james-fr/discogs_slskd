//! M6-U1: the legacy import. These build a database from the schema today's app actually creates
//! (`tests/fixtures/legacy-schema.sql`, generated from `src/db/schema.ts`), fill it the way the old app fills it, and
//! check what the rebuild then holds.
//!
//! The import's honesty is as much under test as its completeness: the old app has no tracks table, so every
//! tracklist here is *derived* from file paths, and a test that only counted rows would not notice the app inventing a
//! shape it does not have.

#![expect(
    clippy::expect_used,
    reason = "a fixture that cannot be built has nothing to assert; failing loudly is the point"
)]

mod harness;

use harness::{ImportHarness, LegacyDb, insert_legacy_release, insert_library_file};
use std::path::PathBuf;

use dss_core::legacy::{legacy_env_path, legacy_secret, parse_env};

#[test]
fn legacy_import_brings_the_collection_across() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/music/library/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/music/library/Broadcast - Tender Buttons/02 Microscopic.flac",
    );

    let mut h = ImportHarness::new();
    let imported = h.import(&legacy);

    assert_eq!(imported.releases, 1, "imported: {imported:?}");
    assert_eq!(imported.skipped, 0, "imported: {imported:?}");
    let rows = h.rows();
    assert_eq!(rows.len(), 1, "the collection has the release");
    let row = &rows[0];
    assert_eq!(row.artist, "Broadcast");
    assert_eq!(row.title, "Tender Buttons");
    assert_eq!(row.scope, domain::Scope::Collection);
    assert_eq!(row.rollup.wanted, 2);
    assert_eq!(
        row.rollup.status(),
        domain::ReleaseStatus::Complete,
        "both files are on disk, so the derived tracklist is complete"
    );
    assert_eq!(row.rollup.filed, 2);
}

#[test]
fn legacy_import_is_idempotent() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/music/library/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );
    let mut h = ImportHarness::new();
    h.import(&legacy);
    let before = h.rows();

    let second = h.import(&legacy);

    assert_eq!(second.releases, 0, "nothing was created the second time");
    assert_eq!(
        second.skipped, 1,
        "the release was recognised and left alone"
    );
    assert_eq!(h.rows(), before, "the collection is unchanged");
}

#[test]
fn legacy_import_derives_tracks_from_library_paths() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    // The old app has no tracklist: these names are all the information there is.
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/02 - Microscopic.flac",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/Black Cat.flac",
    );

    let mut h = ImportHarness::new();
    h.import(&legacy);

    let tracks = h.tracks_of_first();
    assert_eq!(tracks.len(), 3, "one track per file");
    assert_eq!(tracks[0].position.0, "1");
    assert_eq!(
        tracks[0].title, "Paper Girl",
        "the number is dropped from the title"
    );
    assert_eq!(tracks[1].position.0, "2");
    assert_eq!(tracks[1].title, "Microscopic");
    // No number in the name: its place in the folder.
    assert_eq!(tracks[2].position.0, "3");
    assert_eq!(tracks[2].title, "Black Cat");
}

// The import has no tracks table to read, so it derives the tracklist from file names and then has to claim that
// list came from Discogs (`tracks` without `tracklist_fetched` is an invariant violation). Without an explicit
// refetch the launch-time `Fetches::Missing` pass skips every imported release, and the guessed names stay forever.
#[test]
fn the_import_asks_for_every_tracklist_because_the_titles_are_guesses() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/02 - Microscopic.flac",
    );

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    assert_eq!(
        h.queued_fetches(),
        vec![1001],
        "the imported release is queued for its real tracklist"
    );
}

#[test]
fn an_import_that_skipped_everything_queues_no_refetch() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );

    let mut h = ImportHarness::new();
    h.import_from(&legacy);
    let first = h.queued_fetches();
    assert_eq!(first, vec![1001]);

    // A second import adds nothing, so it must not queue another round of the whole collection.
    let outcome = h.import_from(&legacy);
    assert_eq!(outcome.imported.releases, 0);
    assert_eq!(
        h.queued_fetches(),
        first,
        "an import that brought nothing new re-queues nothing"
    );
}

#[test]
fn a_file_the_old_app_filed_keeps_its_path() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(
        &legacy.write(),
        1001,
        "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac",
    );

    let mut h = ImportHarness::new();
    h.import(&legacy);

    let tracks = h.tracks_of_first();
    match &tracks[0].outcome {
        domain::TrackOutcome::Filed { file, path } => {
            assert_eq!(path, "/lib/Broadcast - Tender Buttons/01 Paper Girl.flac");
            assert_ne!(
                file.0, 0,
                "legacy import assigns a real file id — 0 collapses every copy in the UI"
            );
        }
        domain::TrackOutcome::Missing => panic!("the file is on disk; the track must say so"),
    }
}

#[test]
fn legacy_import_keeps_a_release_that_was_never_downloaded_unhunted() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1002,
        "Stereolab",
        "Dots and Loops",
        1,
        None,
        "no_good_match",
    );

    let mut h = ImportHarness::new();
    h.import(&legacy);

    let rows = h.rows();
    assert_eq!(rows.len(), 1);
    // The old app said "gave up"; there are no sources or history here to justify that, so the release is simply
    // trackless rather than falsely failed.
    assert_eq!(rows[0].rollup.status(), domain::ReleaseStatus::NoTracks);
}

#[test]
fn legacy_import_reads_the_wantlist_as_its_own_scope() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1003,
        "Boards of Canada",
        "Music Has the Right",
        0,
        Some("2023-01-01T00:00:00Z"),
        "not_searched",
    );

    let mut h = ImportHarness::new();
    h.import(&legacy);

    let rows = h.rows();
    assert_eq!(rows[0].scope, domain::Scope::Wantlist);
}

#[test]
fn legacy_import_takes_the_settings_it_understands_and_reports_them() {
    let legacy = LegacyDb::new();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES
                ('quality_floor', 'flac'), ('library_dir', '/music/library'), ('something_odd', 'x')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    let imported = h.import(&legacy);

    assert!(imported.settings.contains(&"preferences.quality_floor"));
    assert!(imported.settings.contains(&"folders.library"));
    let settings = h.settings();
    assert_eq!(
        settings.get("preferences.quality_floor"),
        Some(&"flac".to_owned())
    );
    assert!(
        !settings.contains_key("something_odd"),
        "a key with no equivalent is not invented into one"
    );
}

#[test]
fn the_legacy_database_is_only_ever_read() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(&legacy.write(), 1001, "/lib/x/01 A.flac");
    let before = legacy_dump(&legacy.write());

    let mut h = ImportHarness::new();
    h.import(&legacy);

    assert_eq!(
        before,
        legacy_dump(&legacy.write()),
        "the app being replaced is never written to"
    );
}

#[test]
fn a_second_import_adds_only_what_is_new() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    let mut h = ImportHarness::new();
    h.import(&legacy);

    // The old app kept running and synced another record.
    insert_legacy_release(
        &legacy.write(),
        1004,
        "Stereolab",
        "Emperor Tomato Ketchup",
        1,
        None,
        "not_searched",
    );
    let second = h.import(&legacy);

    assert_eq!(second.releases, 1, "only the new record");
    assert_eq!(second.skipped, 1, "the one already here was left alone");
    assert_eq!(h.rows().len(), 2);
}

#[test]
fn the_legacy_dot_env_is_read_without_interpreting_it() {
    let body = "DISCOGS_TOKEN=tok_abc\nSLSKD_API_KEY=\"key with spaces\"\n# comment\nSOULSEEK_PASSWORD=secret\n";
    let pairs = parse_env(body);

    let by_key = |name: &str| {
        pairs
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    };
    assert_eq!(by_key("DISCOGS_TOKEN"), Some("tok_abc"));
    assert_eq!(by_key("SLSKD_API_KEY"), Some("key with spaces"));
    assert_eq!(by_key("SOULSEEK_PASSWORD"), Some("secret"));
    assert_eq!(legacy_secret("DISCOGS_TOKEN"), Some("discogs"));
    assert_eq!(legacy_secret("NOT_A_SECRET"), None);
    assert_eq!(
        legacy_env_path(&PathBuf::from("/data/app.db")),
        PathBuf::from("/data/.env"),
        "beside the database, which is where the old app put it"
    );
}

#[test]
fn a_release_marked_downloaded_with_no_files_is_trackless_rather_than_empty() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1005,
        "Various",
        "Untitled",
        1,
        None,
        "downloaded",
    );

    let mut h = ImportHarness::new();
    let imported = h.import(&legacy);

    assert_eq!(imported.releases, 1);
    assert_eq!(
        h.rows()[0].rollup.status(),
        domain::ReleaseStatus::NoTracks,
        "no files means no tracklist, which the page can say"
    );
    assert_eq!(
        imported.unreadable_files, 0,
        "there were no files to misread"
    );
}

#[test]
fn reading_the_legacy_database_needs_no_import_to_inspect_it() {
    let legacy = LegacyDb::new();
    insert_legacy_release(
        &legacy.write(),
        1001,
        "Broadcast",
        "Tender Buttons",
        1,
        None,
        "downloaded",
    );
    insert_library_file(&legacy.write(), 1001, "/lib/x/01 A.flac");

    let read = harness::read(&legacy);

    assert_eq!(read.len(), 1);
    assert_eq!(read[0].discogs, 1001);
    assert_eq!(read[0].files.len(), 1);
    assert!(read[0].in_collection);
}

fn legacy_dump(conn: &rusqlite::Connection) -> Vec<(i64, String, Option<String>)> {
    conn.prepare("SELECT release_id, status, library_path FROM releases ORDER BY release_id")
        .expect("a query")
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("rows")
        .collect::<Result<_, _>>()
        .expect("read")
}

#[test]
fn legacy_import_moves_the_env_secrets_into_the_keychain() {
    let body = "DISCOGS_TOKEN=tok_from_legacy\nSLSKD_API_KEY=key_from_legacy\nSLSKD_SLSK_PASSWORD=pw_from_legacy\n";
    let mut h = ImportHarness::new();

    let written = h.migrate_secrets(body);

    assert_eq!(written.len(), 3, "all three arrived: {written:?}");
    assert!(written.contains(&"discogs-token"));
    assert!(written.contains(&"slskd-api-key"));
    assert!(written.contains(&"soulseek-password"));
    // Read back through the port, which is what the app does at use time.
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::DiscogsToken)
            .as_deref(),
        Some("tok_from_legacy")
    );
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::BundledSlskdKey)
            .as_deref(),
        Some("key_from_legacy")
    );
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::SoulseekPassword)
            .as_deref(),
        Some("pw_from_legacy")
    );
}

#[test]
fn a_secret_the_rebuild_already_has_is_not_replaced_by_the_old_one() {
    let mut h = ImportHarness::new();
    // The user set the rebuild up first; its token must win over the older .env.
    h.set_secret(dss_core::secrets::SecretKey::DiscogsToken, "newer_token");

    let written = h.migrate_secrets("DISCOGS_TOKEN=older_token\n");

    assert!(written.is_empty(), "nothing was overwritten: {written:?}");
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::DiscogsToken)
            .as_deref(),
        Some("newer_token")
    );
}

#[test]
fn an_empty_or_placeholder_secret_is_not_copied() {
    let mut h = ImportHarness::new();

    let written = h.migrate_secrets("DISCOGS_TOKEN=\nSLSKD_API_KEY=\"\"\nSLSKD_SLSK_PASSWORD=pw\n");

    assert_eq!(
        written,
        vec!["soulseek-password"],
        "only the one with a value: an empty token in the keychain would look configured and fail every call"
    );
    assert_eq!(h.secret(dss_core::secrets::SecretKey::DiscogsToken), None);
}
