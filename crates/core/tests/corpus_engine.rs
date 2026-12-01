//! The engine journey's generated matrix: what the supervisor would run for every install state.
//!
//! `World::engine_plan` runs the app's real plan against the fake keychain and the scenario host, so the matrix
//! covers first launch, onboarding stopped at the Soulseek step, the happy bundled install, and the user's own
//! slskd. The assertions are the contract the supervisor relies on: which variant, which ports and account, and
//! that the key is the one in the keychain.

use dss_core::engine::{EnginePlan, Missing};
use dss_core::secrets::SecretKey;
use dss_core::slskd::SlskdApiKey;
use dss_testkit::{SOULSEEK_USER, World};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Install {
    /// First launch: no folders, no account, no keys.
    Fresh,
    /// Onboarding up to the Soulseek step: folders and Discogs are set.
    BeforeSoulseek,
    /// Onboarding finished: the bundled slskd runs with the saved account.
    Onboarded,
    /// The user pointed the app at their own slskd.
    External,
}

impl Install {
    const ALL: [Self; 4] = [
        Self::Fresh,
        Self::BeforeSoulseek,
        Self::Onboarded,
        Self::External,
    ];

    fn name(self) -> &'static str {
        match self {
            Self::Fresh => "fresh-install",
            Self::BeforeSoulseek => "before-soulseek",
            Self::Onboarded => "bundled",
            Self::External => "external",
        }
    }

    fn world(self) -> Result<World, String> {
        match self {
            Self::Fresh => Ok(World::fresh_install()),
            Self::BeforeSoulseek => Ok(World::before_soulseek()),
            Self::Onboarded => Ok(World::new()),
            Self::External => {
                let mut world = World::new();
                world
                    .user()
                    .use_external_engine("http://nas:5030", "nas-key")
                    .map_err(|error| format!("switching to the external engine: {error}"))?;
                world.run_until_idle();
                Ok(world)
            }
        }
    }
}

#[test]
fn the_engine_journey_matrix() {
    let mut failures = Vec::new();
    for install in Install::ALL {
        if let Err(failure) = run(install) {
            failures.push(format!("{}: {failure}", install.name()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} engine cases failed:\n{}",
        failures.len(),
        Install::ALL.len(),
        failures.join("\n")
    );
    let manifest = dss_testkit::corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("engine")
        .expect("engine is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        Install::ALL.len(),
        "the coverage manifest's engine case count is stale"
    );
}

fn run(install: Install) -> Result<(), String> {
    let world = install.world()?;
    let plan = world.engine_plan();
    match (install, plan) {
        (Install::Fresh, EnginePlan::NotSetUp(missing)) => {
            if missing != Missing::Folders {
                return Err(format!(
                    "a fresh install misses {missing:?}, expected folders"
                ));
            }
            Ok(())
        }
        (Install::BeforeSoulseek, EnginePlan::NotSetUp(missing)) => {
            if missing != Missing::Account {
                return Err(format!(
                    "before the Soulseek step the plan misses {missing:?}, expected the account"
                ));
            }
            Ok(())
        }
        (Install::Onboarded, EnginePlan::Bundled(spec)) => {
            if spec.ports.http != 5230 || spec.ports.https != 5231 {
                return Err(format!("bundled ports are {:?}", spec.ports));
            }
            let account = spec
                .account
                .as_ref()
                .ok_or("the bundled plan runs without the saved account")?;
            if account.username != SOULSEEK_USER {
                return Err(format!(
                    "bundled account is {:?}, expected {SOULSEEK_USER:?}",
                    account.username
                ));
            }
            let key = world
                .secret(SecretKey::BundledSlskdKey)
                .ok_or("the bundled plan has no key in the keychain")?;
            if spec.api_key != key {
                return Err("the bundled plan's key is not the keychain's".to_owned());
            }
            let host = World::host();
            if spec.binary != host.binary || spec.app_dir != host.app_dir {
                return Err("the bundled plan runs outside the host's paths".to_owned());
            }
            Ok(())
        }
        (Install::External, EnginePlan::External { url, api_key }) => {
            if url.as_str() != "http://nas:5030/" {
                return Err(format!("external url is {url}, expected the saved one"));
            }
            if api_key != SlskdApiKey::new("nas-key") {
                return Err("the external plan's key is not the one just saved".to_owned());
            }
            Ok(())
        }
        (install, plan) => Err(format!(
            "{} planned {plan:?}, the wrong variant",
            install.name()
        )),
    }
}
