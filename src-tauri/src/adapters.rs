//! The real adapters, for the app build. `scratch.rs` has the same functions over fakes.

use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use anyhow::Context as _;
use dss_core::App;
use dss_core::clock::Clock;
use dss_core::collection::HttpDiscogs;
use dss_core::engine::{EngineSlskd, Host, HttpConnect, PortCheck, PortProbe, run_engine};
use dss_core::secrets::SecretStore;
use dss_core::slskd::HttpSlskd;
use tauri::{AppHandle, Manager};
use tokio_util::sync::CancellationToken;
use tracing::warn;

#[cfg(not(debug_assertions))]
use crate::keychain::Keychain;

pub(crate) type AppDiscogs = HttpDiscogs;
/// The slskd jobs use; the engine supervisor points it at the bundled slskd or the user's own.
pub(crate) type AppEngine = EngineSlskd<HttpSlskd>;
pub(crate) type AppConnect = HttpConnect;

/// The data directory. `DSS_DATA_DIR` overrides it so the packaged smoke can boot an app against a scratch store
/// without reading or writing the user's real library; nothing else sets it.
#[expect(
    clippy::disallowed_methods,
    reason = "startup is the one place the environment is read, and this is where the data directory is resolved"
)]
pub(crate) fn data_dir(handle: &AppHandle) -> anyhow::Result<PathBuf> {
    if let Some(dir) = std::env::var_os("DSS_DATA_DIR").filter(|dir| !dir.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    handle
        .path()
        .app_data_dir()
        .context("resolving the app data directory")
}

/// Points the library's `FFmpeg` calls at the executable this build carries. A dev build or a missing resource
/// leaves the `PATH` lookup in place, so a developer's own ffmpeg still works.
pub(crate) fn install_ffmpeg(handle: &AppHandle) {
    let name = if cfg!(windows) {
        "ffmpeg.exe"
    } else {
        "ffmpeg"
    };
    let path = if cfg!(debug_assertions) {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../dist/ffmpeg")
            .join(name)
    } else {
        handle
            .path()
            .resource_dir()
            .unwrap_or_default()
            .join("ffmpeg")
            .join(name)
    };
    if path.is_file() {
        tracing::info!(path = %path.display(), "using the bundled ffmpeg");
        dss_core::library::set_bundled_ffmpeg(path);
    } else {
        warn!(path = %path.display(), "no bundled ffmpeg; falling back to PATH");
    }
}

/// Unsigned-era SSOT: `<data>/secrets.json` at 0600 (same as the daemon). A release build that still has Keychain
/// entries and an empty file copies them once, then prefers the file so upgrades do not become stranger prompts.
pub(crate) fn secrets(data_dir: &Path) -> Arc<dyn SecretStore> {
    let file = dss_runtime::secrets::FileSecrets::new(data_dir);
    #[cfg(not(debug_assertions))]
    {
        migrate_keychain_into(&file);
    }
    Arc::new(file)
}

#[cfg(not(debug_assertions))]
fn migrate_keychain_into(file: &dss_runtime::secrets::FileSecrets) {
    use dss_core::secrets::SecretKey;

    match file.is_vacant() {
        Ok(true) => {}
        Ok(false) | Err(_) => return,
    }
    let keychain = Keychain;
    for key in SecretKey::ALL {
        match keychain.get(key) {
            Ok(Some(value)) => {
                if let Err(error) = file.set(key, &value) {
                    tracing::warn!(key = key.name(), %error, "could not copy a keychain secret into the file");
                }
            }
            Ok(None) => {}
            Err(error) => {
                tracing::warn!(key = key.name(), %error, "could not read a keychain secret during migration");
            }
        }
    }
}

pub(crate) fn discogs(clock: Arc<dyn Clock>) -> anyhow::Result<AppDiscogs> {
    HttpDiscogs::production(clock).context("building the Discogs client")
}

pub(crate) fn engine() -> AppEngine {
    EngineSlskd::default()
}

pub(crate) const fn connect(_engine: &Arc<AppEngine>) -> AppConnect {
    HttpConnect
}

/// Keeps the engine running as the settings say until the app exits: the bundled slskd under a watchdog, or the
/// user's own, watched.
pub(crate) async fn run(
    app: App,
    handle: AppHandle,
    engine: Arc<AppEngine>,
    data_dir: PathBuf,
    cancel: CancellationToken,
) {
    let host = Host {
        binary: slskd_binary(&handle),
        app_dir: data_dir.join("slskd"),
        parent: std::process::id(),
        spawn: true,
    };
    run_engine(app, host, HttpConnect, &engine, cancel).await;
}

/// A dev build runs the slskd from `just fetch-slskd` into `dist/`; a packaged one carries its own sidecar at
/// `<resource dir>/slskd/slskd[.exe]`, which `scripts/stage-sidecar.sh` puts there before `tauri build`.
fn slskd_binary(handle: &AppHandle) -> PathBuf {
    let name = if cfg!(windows) { "slskd.exe" } else { "slskd" };
    if cfg!(debug_assertions) {
        let target = if cfg!(target_os = "windows") {
            if cfg!(target_arch = "aarch64") {
                "win32-arm64"
            } else {
                "win32-x64"
            }
        } else if cfg!(target_os = "macos") {
            if cfg!(target_arch = "aarch64") {
                "darwin-arm64"
            } else {
                "darwin-x64"
            }
        } else {
            "linux-x64"
        };
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../dist")
            .join(format!("slskd-{target}"))
            .join(name)
    } else {
        handle
            .path()
            .resource_dir()
            .unwrap_or_default()
            .join("slskd")
            .join(name)
    }
}

/// Asks ifconfig.co whether the listen port is reachable from the internet.
#[derive(Debug)]
pub(crate) struct PortChecker(Option<PortProbe>);

impl PortChecker {
    pub(crate) fn new() -> Self {
        Self(
            PortProbe::production()
                .inspect_err(|failure| warn!(%failure, "the port check is unavailable"))
                .ok(),
        )
    }

    pub(crate) async fn probe(&self, port: u16) -> PortCheck {
        match &self.0 {
            Some(probe) => probe.check(port).await,
            None => PortCheck {
                reachable: false,
                detail: "The port check could not be set up in this build.".to_owned(),
            },
        }
    }
}

/// Nothing to prepare: the user onboards through the UI. Returns whether it onboarded (never, here).
#[expect(
    clippy::unused_async,
    reason = "same signature as scratch's prepare, which onboards"
)]
pub(crate) async fn prepare(
    _app: &App,
    _discogs: &AppDiscogs,
    _data_dir: &Path,
) -> anyhow::Result<bool> {
    Ok(false)
}

impl dss_api::Ports for PortChecker {
    fn check<'a>(
        &'a self,
        port: u16,
    ) -> std::pin::Pin<Box<dyn Future<Output = PortCheck> + Send + 'a>> {
        Box::pin(self.probe(port))
    }
}
