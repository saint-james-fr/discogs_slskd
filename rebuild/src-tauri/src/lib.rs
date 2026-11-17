//! Composition root: the only place real adapters are built and long-lived tasks are started.

pub mod ipc;
#[cfg(not(feature = "scratch"))]
mod keychain;
#[cfg(feature = "scratch")]
mod scratch;

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::Context as _;
use dss_core::clock::{Clock, SystemClock};
use dss_core::secrets::SecretStore;
use dss_core::store::{Readers, Writer, open};
use dss_core::{App, Notice as CoreNotice};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, RunEvent};
use tauri_specta::Event as _;
use tokio::sync::broadcast::error::RecvError;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

/// The Discogs adapter commands and jobs share. Scratch never reaches the real Discogs.
#[cfg(not(feature = "scratch"))]
pub(crate) type AppDiscogs = dss_core::collection::HttpDiscogs;
#[cfg(feature = "scratch")]
pub(crate) type AppDiscogs = dss_testkit::FakeDiscogs;

/// Root of every long-lived task; cancelled when the app exits.
#[derive(Debug, Default)]
struct Lifecycle {
    cancel: CancellationToken,
    tasks: Mutex<Option<JoinHandle<()>>>,
}

pub fn run() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let ipc = ipc::builder();
    let app = tauri::Builder::default()
        .invoke_handler(ipc.invoke_handler())
        .setup(move |tauri_app| {
            ipc.mount_events(tauri_app);
            start(tauri_app.handle())?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .context("building the Tauri app")?;

    app.run(|handle, event| {
        if let RunEvent::Exit = event {
            shut_down(handle);
        }
    });
    Ok(())
}

/// Startup order: data dir → migrations → writer → reads → background tasks (runner, notices).
fn start(handle: &AppHandle) -> anyhow::Result<()> {
    let data_dir = data_dir(handle)?;
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("creating {}", data_dir.display()))?;
    let db_path = data_dir.join("app.db");
    info!(db = %db_path.display(), "opening store");

    let (writer, _thread) = Writer::spawn(open(&db_path)?).context("starting the store writer")?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let app = App::new(writer, Arc::clone(&clock), secrets()).with_readers(Readers::new(&db_path));
    handle.manage(app.clone());
    let discogs = Arc::new(discogs(clock)?);
    handle.manage(Arc::clone(&discogs));

    let lifecycle = Lifecycle::default();
    let cancel = lifecycle.cancel.clone();
    let notices_handle = handle.clone();
    let supervisor = tauri::async_runtime::spawn(async move {
        let mut tasks = JoinSet::new();
        tasks.spawn(bridge_notices(notices_handle, app.clone(), cancel.clone()));
        #[cfg(feature = "scratch")]
        tasks.spawn(scratch::run(app, discogs, cancel));
        while let Some(done) = tasks.join_next().await {
            if let Err(failure) = done {
                error!(%failure, "a background task stopped");
            }
        }
    });
    *lifecycle
        .tasks
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(supervisor);
    handle.manage(lifecycle);
    Ok(())
}

fn shut_down(handle: &AppHandle) {
    let Some(lifecycle) = handle.try_state::<Lifecycle>() else {
        return;
    };
    lifecycle.cancel.cancel();
    let supervisor = lifecycle
        .tasks
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take();
    if let Some(supervisor) = supervisor
        && let Err(failure) = tauri::async_runtime::block_on(supervisor)
    {
        warn!(%failure, "background tasks did not stop cleanly");
    }
}

#[cfg(not(feature = "scratch"))]
fn discogs(clock: Arc<dyn Clock>) -> anyhow::Result<AppDiscogs> {
    AppDiscogs::production(clock).context("building the Discogs client")
}

#[cfg(feature = "scratch")]
#[expect(
    clippy::unnecessary_wraps,
    reason = "same signature as the app's discogs"
)]
fn discogs(_clock: Arc<dyn Clock>) -> anyhow::Result<AppDiscogs> {
    Ok(AppDiscogs::default())
}

/// Scratch never touches the user's keychain; its fake Discogs accepts the token it starts with.
#[cfg(feature = "scratch")]
fn secrets() -> Arc<dyn SecretStore> {
    Arc::new(dss_testkit::MemorySecrets::with_discogs_token())
}

#[cfg(not(feature = "scratch"))]
fn secrets() -> Arc<dyn SecretStore> {
    Arc::new(keychain::Keychain)
}

#[cfg(feature = "scratch")]
#[expect(
    clippy::unnecessary_wraps,
    reason = "same signature as the app's data_dir"
)]
fn data_dir(_handle: &AppHandle) -> anyhow::Result<PathBuf> {
    Ok(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../data/scratch"))
}

#[cfg(not(feature = "scratch"))]
fn data_dir(handle: &AppHandle) -> anyhow::Result<PathBuf> {
    handle
        .path()
        .app_data_dir()
        .context("resolving the app data directory")
}

/// Forwards core notices to the webview. A lagging bridge tells the UI to refetch everything.
async fn bridge_notices(handle: AppHandle, app: App, cancel: CancellationToken) {
    let mut notices = app.subscribe();
    loop {
        let notice = tokio::select! {
            () = cancel.cancelled() => return,
            received = notices.recv() => match received {
                Ok(CoreNotice::ReleaseChanged(id)) => match ipc::ipc_id(id) {
                    Ok(release) => ipc::Notice::ReleaseChanged { release },
                    Err(failure) => {
                        error!(?failure, "a release id does not fit the IPC id; refreshing everything");
                        ipc::Notice::InvalidateAll
                    }
                },
                Err(RecvError::Lagged(missed)) => {
                    warn!(missed, "notice bridge lagged");
                    ipc::Notice::InvalidateAll
                }
                Err(RecvError::Closed) => return,
            },
        };
        if let Err(failure) = notice.emit(&handle) {
            warn!(%failure, "could not send a notice to the webview");
        }
    }
}
