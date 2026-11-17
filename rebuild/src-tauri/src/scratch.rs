//! `just scratch`: fakes instead of the real adapters, in `rebuild/data/scratch`. The first launch onboards
//! through the real commands, so the library fills through a real sync against `FakeDiscogs`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::Context as _;
use dss_core::App;
use dss_core::clock::Clock;
use dss_core::secrets::{SecretError, SecretKey, SecretStore};
use dss_core::settings::Folders;
use dss_testkit::{DISCOGS_TOKEN, FakeDiscogs, RecordedEngine, release};
use tauri::AppHandle;
use tracing::info;

pub(crate) type AppDiscogs = FakeDiscogs;
pub(crate) type AppEngine = RecordedEngine;

#[expect(
    clippy::unnecessary_wraps,
    reason = "same signature as the app's data_dir"
)]
pub(crate) fn data_dir(_handle: &AppHandle) -> anyhow::Result<PathBuf> {
    Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../data/scratch"))
}

/// Never the user's keychain: a file next to the scratch database, so a restart stays connected.
pub(crate) fn secrets(data_dir: &Path) -> Arc<dyn SecretStore> {
    Arc::new(FileSecrets {
        path: data_dir.join("secrets.json"),
        lock: Mutex::new(()),
    })
}

#[expect(
    clippy::unnecessary_wraps,
    reason = "same signature as the app's discogs"
)]
pub(crate) fn discogs(_clock: Arc<dyn Clock>) -> anyhow::Result<AppDiscogs> {
    Ok(FakeDiscogs::default())
}

pub(crate) const fn engine() -> AppEngine {
    RecordedEngine
}

/// Fills `FakeDiscogs`, then onboards once: the folders under the scratch dir, the fake token, a full sync.
pub(crate) async fn prepare(
    app: &App,
    discogs: &AppDiscogs,
    data_dir: &Path,
) -> anyhow::Result<()> {
    for fixture in [
        release(
            1001,
            "Broadcast - Tender Buttons",
            &["1", "2", "3", "4", "5"],
        ),
        release(
            1002,
            "Stereolab - Dots and Loops",
            &["A1", "A2", "B1", "B2"],
        ),
        release(1003, "Boards of Canada - Geogaddi", &["1", "2", "3"]),
        release(2001, "Pram - Helium", &["1", "2"]).wanted(),
    ] {
        discogs.add(&fixture);
    }
    if app.settings().await?.settings.onboarding_done {
        return Ok(());
    }
    let folders = Folders {
        downloads: data_dir.join("downloads"),
        incomplete: data_dir.join("incomplete"),
        library: data_dir.join("library"),
    };
    for path in [&folders.downloads, &folders.incomplete, &folders.library] {
        std::fs::create_dir_all(path).with_context(|| format!("creating {}", path.display()))?;
    }
    app.save_folders(folders).await?;
    app.connect_discogs(discogs, DISCOGS_TOKEN).await?;
    app.finish_onboarding().await?;
    info!("scratch onboarded; the first sync is queued");
    Ok(())
}

#[derive(Debug)]
struct FileSecrets {
    path: PathBuf,
    lock: Mutex<()>,
}

impl FileSecrets {
    fn load(&self) -> Result<HashMap<String, String>, SecretError> {
        match std::fs::read(&self.path) {
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|error| SecretError(error.to_string()))
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(HashMap::new()),
            Err(error) => Err(SecretError(error.to_string())),
        }
    }

    fn update(&self, change: impl FnOnce(&mut HashMap<String, String>)) -> Result<(), SecretError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        let mut values = self.load()?;
        change(&mut values);
        let bytes = serde_json::to_vec(&values).map_err(|error| SecretError(error.to_string()))?;
        #[expect(
            clippy::disallowed_methods,
            reason = "scratch's stand-in for the keychain"
        )]
        std::fs::write(&self.path, bytes).map_err(|error| SecretError(error.to_string()))
    }
}

impl SecretStore for FileSecrets {
    fn get(&self, key: SecretKey) -> Result<Option<String>, SecretError> {
        let _guard = self.lock.lock().unwrap_or_else(PoisonError::into_inner);
        Ok(self.load()?.remove(key.name()))
    }

    fn set(&self, key: SecretKey, value: &str) -> Result<(), SecretError> {
        self.update(|values| {
            values.insert(key.name().to_owned(), value.to_owned());
        })
    }

    fn delete(&self, key: SecretKey) -> Result<(), SecretError> {
        self.update(|values| {
            values.remove(key.name());
        })
    }
}
