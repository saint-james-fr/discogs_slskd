//! `just scratch`: fakes instead of the real adapters, in `rebuild/data/scratch`. The first launch onboards
//! through the real commands, so the library fills through a real sync against `FakeDiscogs`.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::Context as _;
use dss_core::App;
use dss_core::clock::Clock;
use dss_core::engine::{EngineState, PortCheck};
use dss_core::secrets::{SecretError, SecretKey, SecretStore};
use dss_core::settings::Folders;
use dss_testkit::{
    DISCOGS_TOKEN, DiscogsRelease, FakeConnect, FakeDiscogs, FakePeer, FakeSlskd, release,
};
#[cfg(debug_assertions)]
use dss_testkit::{PEER_CONTROL_ADDR, peer_control, serve_peer_control};
use tauri::AppHandle;
use tokio_util::sync::CancellationToken;
use tracing::info;
#[cfg(debug_assertions)]
use tracing::warn;

pub(crate) type AppDiscogs = FakeDiscogs;
pub(crate) type AppEngine = FakeSlskd;
/// "Use my own slskd" reaches the same fake at any address.
pub(crate) type AppConnect = FakeConnect;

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

/// Two peers share part of the scratch library: one in FLAC with a free slot, one in MP3 behind a queue. Peer
/// control (`PEER_CONTROL_ADDR`) changes them while the app runs.
pub(crate) fn engine() -> AppEngine {
    let slskd = FakeSlskd::default();
    let mut flac = FakePeer::new("vinyl-keeper");
    let mut mp3 = FakePeer::new("mp3-sharer").busy(12).speed(200_000);
    for (index, fixture) in library().iter().enumerate() {
        let catalog = &fixture.fetched.catalog;
        let folder = format!("Music\\{}\\{}", catalog.artist, catalog.title);
        let titles: Vec<&str> = fixture
            .fetched
            .tracks
            .iter()
            .map(|track| track.title.as_str())
            .collect();
        if index % 3 == 0 {
            flac = flac.sharing_album(&folder, &titles, "flac");
        }
        if index % 4 == 0 {
            mp3 = mp3.sharing_album(&folder, &titles, "mp3");
        }
    }
    slskd.add_peer(flac);
    slskd.add_peer(mp3);
    slskd
}

pub(crate) fn connect(engine: &Arc<AppEngine>) -> AppConnect {
    FakeConnect::new(Arc::clone(engine))
}

/// No slskd to supervise: the fake is ready while the app runs, unless peer control says otherwise. Peer control
/// has no authentication, so it is served on 127.0.0.1 and in debug builds only.
pub(crate) async fn run(
    app: App,
    _handle: AppHandle,
    engine: Arc<AppEngine>,
    _data_dir: PathBuf,
    cancel: CancellationToken,
) {
    app.set_engine_state(EngineState::Ready);
    #[cfg(debug_assertions)]
    {
        info!("scratch peer control on http://{PEER_CONTROL_ADDR}");
        let router = peer_control(app.clone(), engine);
        if let Err(error) = serve_peer_control(router, cancel.clone().cancelled_owned()).await {
            warn!(%error, "scratch peer control did not start");
        }
    }
    #[cfg(not(debug_assertions))]
    drop(engine);
    cancel.cancelled().await;
    app.set_engine_state(EngineState::Stopped);
}

/// Scratch never leaves the machine: the port reads as forwarded.
#[derive(Debug)]
pub(crate) struct PortChecker;

impl PortChecker {
    pub(crate) const fn new() -> Self {
        Self
    }

    #[expect(
        clippy::unused_async,
        reason = "same signature as the app's port check"
    )]
    pub(crate) async fn check(&self, port: u16) -> PortCheck {
        PortCheck {
            reachable: true,
            detail: format!("Scratch: port {port} reads as reachable without asking the internet."),
        }
    }
}

/// Fills `FakeDiscogs`, then onboards once: the folders under the scratch dir, the fake token, a full sync.
/// Returns whether it onboarded just now.
/// `DSS_SCRATCH_ONBOARDING=manual` (`just scratch manual`) leaves onboarding to the user; the token is
/// `fake-discogs-token`.
pub(crate) async fn prepare(
    app: &App,
    discogs: &AppDiscogs,
    data_dir: &Path,
) -> anyhow::Result<bool> {
    for fixture in library() {
        discogs.add(&fixture);
    }
    #[expect(
        clippy::disallowed_methods,
        reason = "scratch's own switch, set by `just scratch`"
    )]
    let manual = std::env::var("DSS_SCRATCH_ONBOARDING").is_ok_and(|value| value == "manual");
    if manual || app.settings().await?.settings.onboarding_done {
        return Ok(false);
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
    app.save_soulseek_account("scratch-digger", "scratch-password", false)
        .await?;
    app.finish_onboarding().await?;
    info!("scratch onboarded; the first sync is queued");
    Ok(true)
}

const ARTISTS: [&str; 12] = [
    "Broadcast",
    "Stereolab",
    "Boards of Canada",
    "Pram",
    "Björk",
    "Can",
    "Alice Coltrane",
    "Aphex Twin",
    "Sade",
    "Talk Talk",
    "Ésprit Air",
    "808 State",
];
const GENRES: [&str; 6] = [
    "Electronic",
    "Rock",
    "Jazz",
    "Funk / Soul",
    "Pop",
    "Classical",
];
const FORMATS: [&str; 3] = ["Vinyl, LP, Album", "CD, Album", "Vinyl, 12\", 33 ⅓ RPM"];

/// A few hundred releases across artists, decades, genres and both scopes, so every filter has something.
fn library() -> Vec<DiscogsRelease> {
    (0..360_i64)
        .map(|n| {
            let index = usize::try_from(n).unwrap_or_default();
            let artist = ARTISTS[index % ARTISTS.len()];
            let tracks: Vec<String> = (1..=4 + index % 9).map(|track| track.to_string()).collect();
            let tracks: Vec<&str> = tracks.iter().map(String::as_str).collect();
            let mut fixture = release(
                10_000 + n,
                &format!("{artist} - Record {}", n / 12 + 1),
                &tracks,
            );
            let genre = GENRES[index % GENRES.len()].to_owned();
            for catalog in [&mut fixture.listed.catalog, &mut fixture.fetched.catalog] {
                catalog.year =
                    (n % 13 != 0).then(|| 1965 + u16::try_from(n % 60).unwrap_or_default());
                catalog.genres = vec![genre.clone()];
                catalog.label = Some(format!("{artist} Records"));
                catalog.catalog_number = Some(format!("DSS-{n:03}"));
                catalog.format = Some(FORMATS[index % FORMATS.len()].to_owned());
            }
            if n % 5 == 0 {
                fixture.wanted()
            } else {
                fixture
            }
        })
        .collect()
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
