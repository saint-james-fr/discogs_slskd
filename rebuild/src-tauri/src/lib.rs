//! Composition root: the only place real adapters are built and long-lived tasks are started.

#[cfg(not(feature = "scratch"))]
mod adapters;
/// Dev-only file store for secrets. Only the real app has one: scratch runs on fakes and must never touch the
/// keychain or a secrets file.
#[cfg(not(feature = "scratch"))]
mod file_secrets;
pub mod ipc;
#[cfg(not(feature = "scratch"))]
mod keychain;
#[cfg(not(feature = "scratch"))]
mod menu;
#[cfg(feature = "scratch")]
mod scratch;

#[cfg(not(feature = "scratch"))]
use adapters as mode;
#[cfg(feature = "scratch")]
use scratch as mode;

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, PoisonError};

use anyhow::Context as _;
use dss_core::auto_hunt::LiveAuto;
use dss_core::clock::{Clock, SystemClock};
use dss_core::jobs::Origin;
use dss_core::jobs::RunnerConfig;
use dss_core::slskd::Slskd;
use dss_core::store::{Readers, Writer, open};
use dss_core::transfer::{POLL_INTERVAL, tick as transfer_monitor_tick};

/// How often the auto stages take a turn. Slower than the transfer monitor: it only enqueues, and a pass that
/// finds nothing to do costs one read.
const AUTO_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);
use dss_core::{App, Executor, Notice as CoreNotice};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, RunEvent};
use tauri_specta::Event as _;
use tokio::sync::broadcast::error::RecvError;
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tracing::{error, info, warn};
use tracing_subscriber::EnvFilter;

/// The Discogs adapter commands and jobs share. Scratch never reaches the real Discogs.
pub(crate) use mode::AppDiscogs;
/// How "use my own slskd" reaches an address, and the listen-port check. Scratch fakes both.
pub(crate) use mode::{AppConnect, AppEngine, PortChecker};

/// Root of every long-lived task; cancelled when the app exits.
#[derive(Debug, Default)]
struct Lifecycle {
    cancel: CancellationToken,
    tasks: Mutex<Option<JoinHandle<()>>>,
}

pub fn run() -> anyhow::Result<()> {
    // Before any task can build an HTTP client: see `dss_core::crypto`.
    dss_core::crypto::install_crypto_provider();
    // The data directory is resolved before tracing, so the app can also write its log to a file the diagnostics
    // bundle reads. `setup` gets the same path, already created.
    let ipc = ipc::builder();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(ipc.invoke_handler())
        .on_menu_event(|handle, event| {
            #[cfg(not(feature = "scratch"))]
            menu::on_menu_event(handle, event);
            #[cfg(feature = "scratch")]
            drop((handle, event));
        })
        .setup(move |tauri_app| {
            let data_dir = prepare_data_dir(tauri_app.handle())?;
            init_tracing(&data_dir);
            ipc.mount_events(tauri_app);
            start(tauri_app.handle(), data_dir.clone())?;
            #[cfg(not(feature = "scratch"))]
            menu::install(tauri_app.handle())?;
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

/// One log file the diagnostics bundle can read. `never` rotates it, so the tail is a plain read of one path.
const LOG_FILE: &str = "darksoulseek.log";

/// The data directory, created and resolved. `setup` calls this so tracing has somewhere to write.
fn prepare_data_dir(handle: &AppHandle) -> anyhow::Result<PathBuf> {
    let data_dir = mode::data_dir(handle)?;
    std::fs::create_dir_all(&data_dir)
        .with_context(|| format!("creating {}", data_dir.display()))?;
    data_dir
        .canonicalize()
        .with_context(|| format!("resolving {}", data_dir.display()))
}

/// Logs to stdout and to `<data dir>/darksoulseek.log`. A log file that cannot be opened is not fatal: the app runs
/// with stdout only, and the diagnostics bundle says the file is missing.
fn init_tracing(data_dir: &Path) {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
    match std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(data_dir.join(LOG_FILE))
    {
        Ok(file) => {
            let file = Mutex::new(file);
            tracing_subscriber::fmt()
                .with_env_filter(filter)
                .with_writer(file)
                .init();
        }
        Err(_) => tracing_subscriber::fmt().with_env_filter(filter).init(),
    }
}

/// Startup order: migrations → writer → reads → background tasks (notices, engine, runner). On exit every task is
/// cancelled and awaited, so the bundled slskd gets its graceful stop.
fn start(handle: &AppHandle, data_dir: PathBuf) -> anyhow::Result<()> {
    let db_path = data_dir.join("app.db");
    info!(db = %db_path.display(), "opening store");

    let (writer, _thread) = Writer::spawn(open(&db_path)?).context("starting the store writer")?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let app = App::new(writer, Arc::clone(&clock), mode::secrets(&data_dir))
        .with_readers(Readers::new(&db_path));
    handle.manage(app.clone());
    let discogs = Arc::new(mode::discogs(clock)?);
    handle.manage(Arc::clone(&discogs));
    let engine = Arc::new(mode::engine());
    // Managed so a manual lookup can ask Soulseek while the user waits: it runs outside the job queue.
    handle.manage(Arc::clone(&engine));
    handle.manage(mode::connect(&engine));
    handle.manage(PortChecker::new());
    let executor = Arc::new(Executor::new(
        app.clone(),
        Arc::clone(&discogs),
        Arc::clone(&engine),
    ));

    let lifecycle = Lifecycle::default();
    let cancel = lifecycle.cancel.clone();
    let task_handle = handle.clone();
    // The auto loop gets its own clone of the app and the cancel token, so it can share the supervisor.
    let app_for_auto = app.clone();
    let auto_cancel = cancel.clone();
    let supervisor = tauri::async_runtime::spawn(async move {
        let mut tasks = JoinSet::new();
        tasks.spawn(bridge_notices(
            task_handle.clone(),
            app.clone(),
            cancel.clone(),
        ));
        let engine_monitor = Arc::clone(&engine);
        // The tasks take an owned copy: the closure outlives this function's borrow of the data directory.
        let tasks_data_dir = data_dir.clone();
        tasks.spawn(mode::run(
            app.clone(),
            task_handle,
            engine,
            tasks_data_dir.clone(),
            cancel.clone(),
        ));
        tasks.spawn(run_jobs(
            app.clone(),
            discogs,
            executor,
            tasks_data_dir,
            cancel.clone(),
        ));
        tasks.spawn(run_transfer_monitor(app, engine_monitor, cancel.clone()));
        tasks.spawn(run_auto(app_for_auto, auto_cancel));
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

/// Prepares the mode (scratch onboards itself), queues the launch sync, then runs jobs until shutdown.
async fn run_transfer_monitor<S: Slskd>(app: App, slskd: Arc<S>, cancel: CancellationToken) {
    let mut interval = tokio::time::interval(POLL_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            _ = interval.tick() => {
                if let Err(failure) = transfer_monitor_tick(&app, &*slskd, Origin::Background).await {
                    warn!(%failure, "transfer monitor tick failed");
                }
            }
        }
    }
}

/// The auto stages' turn: a pass at a steady interval, which reads the stages, the window and the disk each time.
/// Nothing here reaches slskd directly; a pass only enqueues jobs, and the schedule window gates those in the claim.
async fn run_auto(app: App, cancel: CancellationToken) {
    let mut interval = tokio::time::interval(AUTO_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    loop {
        tokio::select! {
            () = cancel.cancelled() => return,
            _ = interval.tick() => {
                let settings = match app.read(dss_core::settings::current_settings).await {
                    Ok(settings) => settings,
                    Err(failure) => {
                        warn!(%failure, "reading settings for the auto stages failed");
                        continue;
                    }
                };
                if let Err(failure) = app.auto_pass(&LiveAuto::new(settings)).await {
                    warn!(%failure, "an auto pass failed");
                }
            }
        }
    }
}

async fn run_jobs(
    app: App,
    discogs: Arc<AppDiscogs>,
    executor: Arc<Executor<AppDiscogs, AppEngine>>,
    data_dir: PathBuf,
    cancel: CancellationToken,
) {
    let just_onboarded = mode::prepare(&app, &discogs, &data_dir)
        .await
        .unwrap_or_else(|failure| {
            error!(%failure, "preparing the app failed");
            false
        });
    // Onboarding has just queued the full sync; an incremental one on top would only repeat it.
    if !just_onboarded && let Err(failure) = app.on_launch().await {
        error!(%failure, "queuing the launch sync failed");
    }
    let runner = app.runner(executor, RunnerConfig::default());
    if let Err(failure) = runner.run(cancel).await {
        error!(%failure, "the job runner stopped");
    }
}

/// Forwards core notices to the webview. A lagging bridge tells the UI to refetch everything.
async fn bridge_notices(handle: AppHandle, app: App, cancel: CancellationToken) {
    let mut notices = app.subscribe();
    loop {
        let notice = tokio::select! {
            () = cancel.cancelled() => return,
            received = notices.recv() => match received {
                // The webview refetches the release either way; its search activity is part of the row.
                Ok(CoreNotice::ReleaseChanged(id) | CoreNotice::JobsChanged(id)) => match ipc::ipc_id(id) {
                    Ok(release) => ipc::Notice::ReleaseChanged { release },
                    Err(failure) => {
                        error!(?failure, "a release id does not fit the IPC id; refreshing everything");
                        ipc::Notice::InvalidateAll
                    }
                },
                Ok(CoreNotice::EngineChanged) => ipc::Notice::EngineChanged,
                Ok(CoreNotice::RankingChanged) => ipc::Notice::RankingChanged,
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
