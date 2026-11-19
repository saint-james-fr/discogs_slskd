//! The import as the app offers it (`import_from`): what it finds, what it carries over beyond the releases, and
//! that the old database is still only read.

#![expect(
    clippy::disallowed_methods,
    reason = "the legacy fixture is a real database and .env on disk, which is what the import has to read"
)]

mod harness;

use dss_core::legacy::status;
use harness::{
    ImportHarness, LegacyDb, insert_legacy_release, insert_library_file, set_legacy_covers,
};

fn a_legacy_database() -> LegacyDb {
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
    legacy
}

#[test]
fn a_database_that_is_not_there_is_an_answer_not_a_failure() {
    let legacy = LegacyDb::new();
    let missing = legacy.path().with_file_name("never-existed.db");

    let found = status(&missing).expect("asking is not an error");

    assert!(!found.found);
    assert_eq!(found.releases, 0);
}

#[test]
fn the_status_counts_what_the_button_would_bring_over() {
    let legacy = a_legacy_database();

    let found = status(legacy.path()).expect("the status");

    assert!(found.found);
    assert_eq!(found.releases, 1);
    assert_eq!(found.files, 1);
    assert!(!found.has_env, "no .env was written beside this fixture");
}

#[test]
fn the_account_carries_over_so_setup_does_not_ask_again_for_it() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('soulseek_username', 'digger')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    h.import_account(&legacy);

    let settings = h.settings();
    assert_eq!(
        settings.get("soulseek.username"),
        Some(&"digger".to_owned())
    );
    assert_eq!(
        settings.get("onboarding.done"),
        Some(&"1".to_owned()),
        "the import is what finishes setup, so the app opens on the library"
    );
}

#[test]
fn no_account_means_setup_stays_the_users_to_finish() {
    let legacy = a_legacy_database();

    let mut h = ImportHarness::new();
    h.import_account(&legacy);

    assert!(
        !h.settings().contains_key("onboarding.done"),
        "without a Soulseek account there is nothing to call done"
    );
}

#[test]
fn the_whole_import_leaves_the_old_database_exactly_as_it_was() {
    let legacy = a_legacy_database();
    let before = std::fs::read(legacy.path()).expect("the fixture bytes");

    let mut h = ImportHarness::new();
    let imported = h.import(&legacy);

    assert_eq!(imported.releases, 1);
    assert_eq!(
        before,
        std::fs::read(legacy.path()).expect("the fixture bytes"),
        "byte for byte: the app being replaced is never written to"
    );
}

#[test]
fn one_call_brings_the_releases_the_secrets_and_the_account() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('soulseek_username', 'digger')",
            [],
        )
        .expect("settings");
    std::fs::write(
        legacy.path().with_file_name(".env"),
        "DISCOGS_TOKEN=tok_from_legacy\nSLSKD_SLSK_PASSWORD=pw_from_legacy\nSLSKD_SLSK_USERNAME=digger\n",
    )
    .expect("the old .env");

    let mut h = ImportHarness::new();
    let outcome = h.import_from(&legacy);

    assert_eq!(outcome.imported.releases, 1);
    assert_eq!(
        outcome.secrets.len(),
        2,
        "both secrets: {:?}",
        outcome.secrets
    );
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::DiscogsToken)
            .as_deref(),
        Some("tok_from_legacy")
    );
    assert_eq!(
        h.settings().get("soulseek.username"),
        Some(&"digger".to_owned())
    );
    assert_eq!(h.rows().len(), 1);
}

#[test]
fn the_folders_come_from_the_dot_env_because_two_of_them_live_only_there() {
    let legacy = a_legacy_database();
    std::fs::write(
        legacy.path().with_file_name(".env"),
        "SLSKD_DOWNLOADS_HOST_DIR=/music/downloads\nSLSKD_INCOMPLETE_HOST_DIR=/music/incomplete\n",
    )
    .expect("the old .env");

    let mut h = ImportHarness::new();
    let outcome = h.import_from(&legacy);

    assert_eq!(outcome.folders, 2, "both .env folders");
    let settings = h.settings();
    assert_eq!(
        settings.get("folders.downloads"),
        Some(&"/music/downloads".to_owned())
    );
    assert_eq!(
        settings.get("folders.incomplete"),
        Some(&"/music/incomplete".to_owned())
    );
}

#[test]
fn a_folder_the_user_already_set_here_is_not_replaced() {
    let legacy = a_legacy_database();
    std::fs::write(
        legacy.path().with_file_name(".env"),
        "SLSKD_DOWNLOADS_HOST_DIR=/old/downloads\n",
    )
    .expect("the old .env");

    let mut h = ImportHarness::new();
    h.set_folder("folders.downloads", "/new/downloads");
    h.import_from(&legacy);

    assert_eq!(
        h.settings().get("folders.downloads"),
        Some(&"/new/downloads".to_owned()),
        "the newer value wins, as with the secrets"
    );
}

#[test]
fn a_blank_folder_in_the_old_dot_env_is_not_written() {
    let legacy = a_legacy_database();
    std::fs::write(
        legacy.path().with_file_name(".env"),
        "SLSKD_DOWNLOADS_HOST_DIR=\nLIBRARY_DIR=/music/library\n",
    )
    .expect("the old .env");

    let mut h = ImportHarness::new();
    let outcome = h.import_from(&legacy);

    assert_eq!(outcome.folders, 1, "only the one with a value");
    assert!(
        !h.settings().contains_key("folders.downloads"),
        "an empty path would be a folder nothing can use"
    );
}

#[test]
fn the_discogs_token_comes_from_the_old_settings_table_not_the_keychain() {
    let legacy = a_legacy_database();
    // Where the old app's wizard actually wrote it.
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('discogs_token', 'tok_from_table')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    let outcome = h.import_from(&legacy);

    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::DiscogsToken)
            .as_deref(),
        Some("tok_from_table"),
        "read as plain SQL, so no keychain prompt can block it"
    );
    assert!(
        outcome.secrets.contains(&"discogs-token"),
        "and the report says so: {:?}",
        outcome.secrets
    );
}

#[test]
fn a_token_already_set_here_beats_the_old_table() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('discogs_token', 'older_token')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    h.set_secret(dss_core::secrets::SecretKey::DiscogsToken, "newer_token");
    h.import_from(&legacy);

    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::DiscogsToken)
            .as_deref(),
        Some("newer_token")
    );
}

#[test]
fn a_blank_token_in_the_old_table_is_not_written() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('discogs_token', '   ')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    assert_eq!(h.secret(dss_core::secrets::SecretKey::DiscogsToken), None);
}

#[test]
fn the_account_and_password_are_the_names_the_old_app_actually_wrote() {
    let legacy = a_legacy_database();
    // The old app's spelling: `SLSKD_SLSK_*`, not `SOULSEEK_*`. Reading the wrong name finds nothing.
    std::fs::write(
        legacy.path().with_file_name(".env"),
        "SLSKD_SLSK_USERNAME=digger\nSLSKD_SLSK_PASSWORD=secret\n",
    )
    .expect("the old .env");

    let mut h = ImportHarness::new();
    let outcome = h.import_from(&legacy);

    assert_eq!(
        h.settings().get("soulseek.username"),
        Some(&"digger".to_owned()),
        "the account is in .env, not the settings table"
    );
    assert_eq!(
        outcome.secrets,
        vec!["soulseek-password"],
        "and its password reaches the keychain"
    );
    assert_eq!(
        h.secret(dss_core::secrets::SecretKey::SoulseekPassword)
            .as_deref(),
        Some("secret")
    );
}

#[test]
fn the_old_apps_on_off_switches_are_translated_not_copied() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES
                ('auto_hunt_enabled', 'on'), ('disk_guard_enabled', 'off')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    let settings = h.settings();
    assert_eq!(
        settings.get("preferences.auto_search"),
        Some(&"1".to_owned()),
        "\"on\" is this app's \"1\"; copying it verbatim makes every settings read fail"
    );
    assert_eq!(settings.get("disk_guard.enabled"), Some(&"0".to_owned()));
}

#[test]
fn a_setting_that_is_not_a_switch_this_app_knows_is_left_out() {
    let legacy = a_legacy_database();
    legacy
        .write()
        .execute(
            "INSERT INTO settings (key, value) VALUES ('auto_hunt_enabled', 'maybe')",
            [],
        )
        .expect("settings");

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    assert!(
        !h.settings().contains_key("preferences.auto_search"),
        "not a value the reader can hold: absent beats a settings read that throws"
    );
}

#[test]
fn a_second_call_is_harmless() {
    let legacy = a_legacy_database();

    let mut h = ImportHarness::new();
    let first = h.import_from(&legacy);
    let second = h.import_from(&legacy);

    assert_eq!(first.imported.releases, 1);
    assert_eq!(second.imported.releases, 0, "nothing new to create");
    assert_eq!(
        second.imported.skipped, 1,
        "the one already here was left alone"
    );
    assert_eq!(h.rows().len(), 1, "still one release, not two");
}

#[test]
fn the_covers_come_across_so_the_library_is_not_a_wall_of_placeholders() {
    let legacy = a_legacy_database();
    set_legacy_covers(
        &legacy.write(),
        1001,
        "https://i.discogs.com/cover.jpeg",
        "https://i.discogs.com/thumb.jpeg",
    );

    let mut h = ImportHarness::new();
    h.import_from(&legacy);

    let row = &h.rows()[0];
    assert_eq!(
        row.thumb_url.as_deref(),
        Some("https://i.discogs.com/thumb.jpeg"),
        "the old app had an image for this release; dropping it loses 2815 covers"
    );
}
