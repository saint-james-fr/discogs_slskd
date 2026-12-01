use dss_core::engine::{BUNDLED_PORTS, EnginePlan, Missing, SidecarSpec, SoulseekAccount};
use dss_core::secrets::SecretKey;
use dss_core::settings::{EngineMode, SettingsError};
use dss_core::slskd::{SlskdApiKey, SlskdError};
use dss_testkit::World;

const PASSWORD: &str = "hunter2-correct-horse";

fn bundled(plan: EnginePlan) -> SidecarSpec {
    match plan {
        EnginePlan::Bundled(spec) => spec,
        other @ (EnginePlan::NotSetUp(_) | EnginePlan::External { .. }) => {
            panic!("expected the bundled slskd, got {other:?}")
        }
    }
}

/// 1.3: a dedicated account, its password in the keychain, a generated API key, and the bundled slskd set up
/// with them. Onboarding finishes only once the step is done.
#[test]
fn onboarding_soulseek_account() {
    let mut w = World::before_soulseek();
    assert_eq!(w.engine_plan(), EnginePlan::NotSetUp(Missing::Account));
    let early = w.user().finish_onboarding();
    assert!(
        matches!(early, Err(SettingsError::SoulseekMissing)),
        "{early:?}"
    );

    let view = w
        .user()
        .save_soulseek_account(" digger ", PASSWORD, false)
        .unwrap();

    assert_eq!(view.settings.soulseek_username.as_deref(), Some("digger"));
    assert!(view.soulseek_password_set);
    assert_eq!(view.settings.engine, EngineMode::Bundled);
    assert!(!format!("{view:?}").contains(PASSWORD));
    assert_eq!(
        w.secret(SecretKey::SoulseekPassword).as_deref(),
        Some(PASSWORD)
    );
    assert!(
        !w.stored_settings()
            .iter()
            .any(|value| value.contains(PASSWORD)),
        "the password reached the settings table"
    );

    let key = w.secret(SecretKey::BundledSlskdKey).unwrap();
    assert_eq!(key.len(), 64);
    let spec = bundled(w.engine_plan());
    assert_eq!(
        spec.account,
        Some(SoulseekAccount {
            username: "digger".to_owned(),
            password: PASSWORD.to_owned(),
        })
    );
    assert_eq!(spec.api_key, key);
    assert_eq!(spec.ports, BUNDLED_PORTS);
    assert_eq!(spec.downloads, w.folders().downloads);
    assert_eq!(spec.incomplete, w.folders().incomplete);
    assert_eq!(spec.app_dir, World::host().app_dir);
    assert_eq!(spec.binary, World::host().binary);
    assert_eq!(spec.parent, World::host().parent);
    assert!(
        w.user()
            .finish_onboarding()
            .unwrap()
            .settings
            .onboarding_done
    );
}

#[test]
fn the_bundled_slskd_waits_for_folders_and_an_account() {
    let mut w = World::fresh_install();
    assert_eq!(w.engine_plan(), EnginePlan::NotSetUp(Missing::Folders));

    let folders = w.folders();
    w.user().save_folders(folders).unwrap();
    assert_eq!(w.engine_plan(), EnginePlan::NotSetUp(Missing::Account));

    let blank = w.user().save_soulseek_account("  ", PASSWORD, false);
    assert!(
        matches!(blank, Err(SettingsError::UsernameRequired)),
        "{blank:?}"
    );
    let no_password = w.user().save_soulseek_account("digger", "", false);
    assert!(
        matches!(no_password, Err(SettingsError::PasswordRequired)),
        "{no_password:?}"
    );
    assert_eq!(w.engine_plan(), EnginePlan::NotSetUp(Missing::Account));
    assert_eq!(w.secret(SecretKey::BundledSlskdKey), None);
}

/// 1.8: running the Soulseek step again keeps the API key (and the password when left blank), and another
/// account needs a confirmation because it signs the current one out.
#[test]
fn rerunning_onboarding_keeps_the_key() {
    let mut w = World::before_soulseek();
    w.user()
        .save_soulseek_account("digger", PASSWORD, false)
        .unwrap();
    let key = w.secret(SecretKey::BundledSlskdKey).unwrap();

    w.user().save_soulseek_account("digger", "", false).unwrap();
    assert_eq!(w.secret(SecretKey::BundledSlskdKey), Some(key.clone()));
    assert_eq!(
        w.secret(SecretKey::SoulseekPassword).as_deref(),
        Some(PASSWORD)
    );

    w.user()
        .save_soulseek_account("digger", "new-password", false)
        .unwrap();
    assert_eq!(
        w.secret(SecretKey::SoulseekPassword).as_deref(),
        Some("new-password")
    );

    let swap = w
        .user()
        .save_soulseek_account("crate-digger", "other", false);
    assert!(
        matches!(&swap, Err(SettingsError::AccountSwapNeedsConfirm { current }) if current == "digger"),
        "{swap:?}"
    );
    assert_eq!(
        w.settings().settings.soulseek_username.as_deref(),
        Some("digger")
    );
    assert_eq!(
        w.secret(SecretKey::SoulseekPassword).as_deref(),
        Some("new-password")
    );

    let blank_swap = w.user().save_soulseek_account("crate-digger", "", true);
    assert!(
        matches!(blank_swap, Err(SettingsError::PasswordRequired)),
        "{blank_swap:?}"
    );

    w.user()
        .save_soulseek_account("crate-digger", "other", true)
        .unwrap();
    assert_eq!(w.secret(SecretKey::BundledSlskdKey), Some(key.clone()));
    let spec = bundled(w.engine_plan());
    assert_eq!(spec.api_key, key);
    assert_eq!(
        spec.account.map(|account| account.username).as_deref(),
        Some("crate-digger")
    );
}

/// External mode: the user's own slskd is kept only once it answers with the key; switching back to the bundled
/// one keeps the address for next time.
#[test]
fn an_external_slskd_is_checked_before_it_is_kept() {
    let mut w = World::new();

    let address = w.user().use_external_engine("nas:5030", "key");
    assert!(
        matches!(address, Err(SettingsError::EngineUrlInvalid)),
        "{address:?}"
    );
    let no_key = w.user().use_external_engine("http://nas:5030", "  ");
    assert!(
        matches!(no_key, Err(SettingsError::EngineKeyRequired)),
        "{no_key:?}"
    );

    w.slskd().fail_next(SlskdError::Unauthorized);
    let wrong_key = w.user().use_external_engine("http://nas:5030", "wrong");
    assert!(
        matches!(wrong_key, Err(SettingsError::EngineKeyRejected)),
        "{wrong_key:?}"
    );
    w.slskd().set_up(false);
    let down = w.user().use_external_engine("http://nas:5030", "key");
    assert!(
        matches!(down, Err(SettingsError::EngineUnavailable(_))),
        "{down:?}"
    );
    assert_eq!(w.settings().settings.engine, EngineMode::Bundled);
    assert_eq!(w.secret(SecretKey::ExternalSlskdKey), None);

    w.slskd().set_up(true);
    let view = w
        .user()
        .use_external_engine("http://nas:5030", " nas-key ")
        .unwrap();
    assert_eq!(
        view.settings.engine,
        EngineMode::External {
            url: "http://nas:5030/".to_owned()
        }
    );
    assert!(view.external_key_set);
    assert!(view.soulseek_ready());
    assert!(!format!("{view:?}").contains("nas-key"));
    assert_eq!(
        w.engine_plan(),
        EnginePlan::External {
            url: "http://nas:5030/".parse().unwrap(),
            api_key: SlskdApiKey::new("nas-key"),
        }
    );

    w.user().use_bundled_engine().unwrap();
    assert!(matches!(w.engine_plan(), EnginePlan::Bundled(_)));
    w.user()
        .use_external_engine("http://nas:5030", "nas-key")
        .unwrap();
    assert!(matches!(w.engine_plan(), EnginePlan::External { .. }));
}
