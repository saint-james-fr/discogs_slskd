use std::path::PathBuf;

use domain::QualityTier;
use domain::search::TierOrder;
use dss_core::collection::DiscogsError;
use dss_core::settings::{Folder, Folders, Preferences, SettingsError};
use dss_testkit::{DISCOGS_TOKEN, DISCOGS_USER, SOULSEEK_PASSWORD, SOULSEEK_USER, World};

#[test]
fn a_fresh_install_needs_onboarding_with_nothing_automatic() {
    let w = World::fresh_install();

    let view = w.settings();

    assert!(!view.settings.onboarding_done);
    assert!(!view.discogs_connected);
    assert_eq!(view.settings.folders, None);
    assert_eq!(view.settings.preferences, Preferences::default());
    assert!(!view.settings.preferences.auto_search);
    assert!(!view.settings.preferences.auto_transfer);
}

#[test]
fn settings_view_has_no_secrets() {
    let mut w = World::fresh_install();

    let view = w.user().connect_discogs(DISCOGS_TOKEN).unwrap();

    assert!(view.discogs_connected);
    assert_eq!(
        view.settings.discogs_username.as_deref(),
        Some(DISCOGS_USER)
    );
    assert!(!format!("{view:?}").contains(DISCOGS_TOKEN));
}

#[test]
fn onboarding_rejects_a_bad_discogs_token() {
    let mut w = World::fresh_install();

    let wrong = w.user().connect_discogs("not-my-token");
    assert!(
        matches!(wrong, Err(SettingsError::TokenRejected)),
        "{wrong:?}"
    );

    let blank = w.user().connect_discogs("   ");
    assert!(
        matches!(blank, Err(SettingsError::TokenRequired)),
        "{blank:?}"
    );

    w.discogs()
        .fail_next(DiscogsError::Unreachable("offline".into()));
    let offline = w.user().connect_discogs(DISCOGS_TOKEN);
    assert!(
        matches!(offline, Err(SettingsError::DiscogsUnavailable(_))),
        "{offline:?}"
    );

    let view = w.settings();
    assert!(!view.discogs_connected);
    assert_eq!(view.settings.discogs_username, None);
    assert_eq!(
        w.discogs().requests(),
        ["identity", "identity"],
        "a blank token is refused without asking Discogs"
    );
}

#[test]
fn a_token_with_surrounding_spaces_is_kept_trimmed() {
    let mut w = World::fresh_install();

    let view = w
        .user()
        .connect_discogs(&format!("  {DISCOGS_TOKEN}\n"))
        .unwrap();

    assert!(view.discogs_connected);
}

#[test]
fn folders_must_be_full_paths() {
    let mut w = World::fresh_install();
    let folders = Folders {
        incomplete: PathBuf::from("incomplete"),
        ..w.folders()
    };

    let refused = w.user().save_folders(folders);

    assert!(
        matches!(
            refused,
            Err(SettingsError::FolderNotAbsolute(Folder::Incomplete))
        ),
        "{refused:?}"
    );
    assert_eq!(w.settings().settings.folders, None);
}

#[test]
fn onboarding_finishes_only_with_folders_discogs_and_soulseek() {
    let mut w = World::fresh_install();

    let early = w.user().finish_onboarding();
    assert!(
        matches!(early, Err(SettingsError::FoldersMissing)),
        "{early:?}"
    );

    let folders = w.folders();
    w.user().save_folders(folders).unwrap();
    let no_discogs = w.user().finish_onboarding();
    assert!(
        matches!(no_discogs, Err(SettingsError::DiscogsMissing)),
        "{no_discogs:?}"
    );

    w.user().connect_discogs(DISCOGS_TOKEN).unwrap();
    let no_soulseek = w.user().finish_onboarding();
    assert!(
        matches!(no_soulseek, Err(SettingsError::SoulseekMissing)),
        "{no_soulseek:?}"
    );

    w.user()
        .save_soulseek_account(SOULSEEK_USER, SOULSEEK_PASSWORD, false)
        .unwrap();
    let done = w.user().finish_onboarding().unwrap();

    assert!(done.settings.onboarding_done);
    assert_eq!(done.settings.folders, Some(w.folders()));
}

#[test]
fn preferences_are_read_back_as_saved() {
    let mut w = World::fresh_install();
    let preferences = Preferences {
        quality_floor: Some(QualityTier::Mp3High),
        queue_wait_minutes: 5,
        tier_order: TierOrder::new([
            QualityTier::Flac,
            QualityTier::Wav,
            QualityTier::Alac,
            QualityTier::Mp3High,
            QualityTier::Mp3Low,
            QualityTier::Other,
        ])
        .unwrap(),
        auto_search: true,
        auto_transfer: false,
        auto_include_wantlist: true,
    };

    w.user().save_preferences(preferences).unwrap();
    assert_eq!(w.settings().settings.preferences, preferences);

    w.user().save_preferences(Preferences::default()).unwrap();
    assert_eq!(w.settings().settings.preferences, Preferences::default());
}
