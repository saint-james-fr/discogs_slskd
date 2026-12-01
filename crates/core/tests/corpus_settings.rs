//! The settings journey's generated matrix: what the app accepts, what it refuses, and what never leaves it.
//!
//! The folder axis is the validation rule the settings page relies on (only absolute paths); the preference axis is
//! the quality floor the download rules read. The secret test is the other half of "settings": none of the four
//! keychain values may appear in the settings table or in the view handed to the webview.

use std::path::PathBuf;

use dss_core::secrets::SecretKey;
use dss_core::settings::{Folder, Folders, Preferences, SettingsError};
use dss_testkit::World;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FoldersCase {
    Valid,
    Relative,
    Empty,
}

impl FoldersCase {
    const ALL: [Self; 3] = [Self::Valid, Self::Relative, Self::Empty];

    fn name(self) -> &'static str {
        match self {
            Self::Valid => "absolute",
            Self::Relative => "relative",
            Self::Empty => "empty",
        }
    }

    fn folders(self, world: &World) -> Folders {
        match self {
            Self::Valid => world.folders(),
            Self::Relative => Folders {
                downloads: PathBuf::from("downloads"),
                incomplete: PathBuf::from("incomplete"),
                library: PathBuf::from("library"),
            },
            Self::Empty => Folders {
                downloads: PathBuf::new(),
                incomplete: PathBuf::new(),
                library: PathBuf::new(),
            },
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Floor {
    None,
    Mp3_320,
    Wav,
}

impl Floor {
    const ALL: [Self; 3] = [Self::None, Self::Mp3_320, Self::Wav];

    fn value(self) -> Option<domain::QualityTier> {
        match self {
            Self::None => None,
            Self::Mp3_320 => Some(domain::QualityTier::Mp3High),
            Self::Wav => Some(domain::QualityTier::Wav),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::None => "floor-none",
            Self::Mp3_320 => "floor-mp3-320",
            Self::Wav => "floor-wav",
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct Case {
    folders: FoldersCase,
    floor: Floor,
}

impl Case {
    fn id(self) -> String {
        format!("{}/{}", self.folders.name(), self.floor.name())
    }
}

#[test]
fn the_settings_journey_matrix() {
    let cases = cases();
    let mut failures = Vec::new();
    for case in &cases {
        if let Err(failure) = run(*case) {
            failures.push(format!("{}: {failure}", case.id()));
        }
    }
    assert!(
        failures.is_empty(),
        "{} of {} settings cases failed:\n{}",
        failures.len(),
        cases.len(),
        failures.join("\n")
    );
    let manifest = dss_testkit::corpus::coverage().expect("the committed coverage manifest loads");
    let entry = manifest
        .journey("settings")
        .expect("settings is in the coverage manifest");
    assert_eq!(
        usize::try_from(entry.cases).unwrap_or(usize::MAX),
        cases.len(),
        "the coverage manifest's settings case count is stale"
    );
}

fn cases() -> Vec<Case> {
    let mut cases = Vec::new();
    for folders in FoldersCase::ALL {
        for floor in Floor::ALL {
            cases.push(Case { folders, floor });
        }
    }
    cases
}

fn run(case: Case) -> Result<(), String> {
    let mut world = World::new();
    let folders = case.folders.folders(&world);
    let saved = world.user().save_folders(folders.clone());
    match (case.folders, saved) {
        (FoldersCase::Valid, Ok(view)) => {
            if view.settings.folders.as_ref() != Some(&folders) {
                return Err("the saved folders are not the ones in effect".to_owned());
            }
        }
        (FoldersCase::Relative | FoldersCase::Empty, Err(error)) => {
            if !matches!(error, SettingsError::FolderNotAbsolute(Folder::Downloads)) {
                return Err(format!(
                    "{} folders were refused with {error:?}, expected the downloads folder first",
                    case.folders.name()
                ));
            }
        }
        (folders_case, outcome) => {
            return Err(format!(
                "{} folders were {}",
                folders_case.name(),
                match outcome {
                    Ok(_) => "accepted".to_owned(),
                    Err(error) => format!("refused with {error:?}"),
                }
            ));
        }
    }

    let view = world
        .user()
        .save_preferences(Preferences {
            quality_floor: case.floor.value(),
            ..Preferences::default()
        })
        .map_err(|error| format!("saving preferences: {error}"))?;
    if view.settings.preferences.quality_floor != case.floor.value() {
        return Err(format!(
            "the floor in effect is {:?}, expected {:?}",
            view.settings.preferences.quality_floor,
            case.floor.value()
        ));
    }
    Ok(())
}

/// The four keychain values must never be readable from the settings table or the view the webview receives.
#[test]
fn no_secret_ever_leaves_the_keychain() {
    let mut world = World::new();
    world.run_until_idle();
    let secrets: Vec<String> = SecretKey::ALL
        .iter()
        .filter_map(|key| world.secret(*key))
        .collect();
    assert!(
        secrets.len() >= 3,
        "an onboarded install keeps at least the Discogs token, the Soulseek password and the bundled key"
    );

    let stored = world.stored_settings().join("\n");
    for secret in &secrets {
        assert!(
            !stored.contains(secret),
            "a secret landed in the settings table"
        );
    }
    let view = format!("{:?}", world.settings());
    for secret in &secrets {
        assert!(!view.contains(secret), "a secret reached the settings view");
    }
    let settings = world.settings();
    assert!(settings.discogs_connected);
    assert!(settings.soulseek_password_set);
    assert!(
        !settings.external_key_set,
        "no external engine is configured"
    );
}
