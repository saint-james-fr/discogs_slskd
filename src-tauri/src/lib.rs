//! This shell's composition root: it builds the desktop's adapters and starts its long-lived tasks. The daemon has its
//! own, over the same `dss-api` surface.

#[cfg(not(feature = "scratch"))]
mod adapters;
pub mod ipc;
#[cfg(not(feature = "scratch"))]
#[cfg(not(debug_assertions))]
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
use dss_core::clock::{Clock, SystemClock};
use dss_core::store::{Readers, Writer, open};
use dss_core::{App, Executor, Notice as CoreNotice};
use dss_runtime::{LOG_FILE, Paths};
use tauri::async_runtime::JoinHandle;
use tauri::{AppHandle, Manager, RunEvent};
use tauri_specta::Event as _;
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
    let mut builder = tauri::Builder::default();
    if single_instance_allowed() {
        // A second window on the same store would be a second job runner: focus the one that is already there.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                window.unminimize().ok();
                window.set_focus().ok();
            }
        }));
    }
    let app = builder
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
            mode::install_ffmpeg(tauri_app.handle());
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

/// Whether this process may take the single-instance slot. Debug builds skip it so `just dev` and `just scratch`
/// can run together, and the packaged-boot smoke sets `DSS_DATA_DIR` to boot a second instance on purpose.
#[expect(
    clippy::disallowed_methods,
    reason = "the packaged smoke's data dir is the one environment read startup needs"
)]
fn single_instance_allowed() -> bool {
    !cfg!(debug_assertions) && std::env::var_os("DSS_DATA_DIR").is_none()
}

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
    // Before the store is opened: a folder that belongs to the daemon is not ours to migrate or write.
    let owner = dss_runtime::posture::claim(&data_dir, dss_runtime::Posture::Desktop)
        .inspect_err(
            |failure| error!(%failure, "the data folder is in use by another installation"),
        )
        .context("claiming the data folder")?;
    // Managed, so the claim outlives this setup call: the folder belongs to this app while it runs.
    handle.manage(owner);

    let paths = Paths::desktop(data_dir.clone());
    let db_path = paths.db();
    info!(db = %db_path.display(), "opening store");

    let (writer, _thread) = Writer::spawn(open(&db_path)?).context("starting the store writer")?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let app = App::new(writer, Arc::clone(&clock), mode::secrets(&data_dir))
        .with_readers(Readers::new(&db_path));
    handle.manage(app.clone());
    let discogs = Arc::new(mode::discogs(clock)?);
    let engine = Arc::new(mode::engine());
    // The same surface the daemon's HTTP routes also call; a Tauri command is a wrapper over it.
    handle.manage(dss_api::Api {
        app: app.clone(),
        paths: paths.clone(),
        discogs: Arc::clone(&discogs),
        engine: Arc::clone(&engine),
        connect: mode::connect(&engine),
        port: Arc::new(PortChecker::new()),
    });
    let executor = Arc::new(Executor::new(
        app.clone(),
        Arc::clone(&discogs),
        Arc::clone(&engine),
    ));

    let lifecycle = Lifecycle::default();
    let cancel = lifecycle.cancel.clone();
    let task_handle = handle.clone();

    let notices: Arc<dyn dss_runtime::Sink> = Arc::new(WebviewSink {
        handle: task_handle.clone(),
    });
    let prepare = {
        let app = app.clone();
        let discogs = Arc::clone(&discogs);
        let data_dir = data_dir.clone();
        async move {
            mode::prepare(&app, &discogs, &data_dir)
                .await
                .unwrap_or_else(|failure| {
                    error!(%failure, "preparing the app failed");
                    false
                })
        }
    };
    let tasks: Vec<dss_runtime::Task> = vec![
        Box::pin(dss_runtime::forward(app.clone(), notices, cancel.clone())),
        Box::pin(mode::run(
            app.clone(),
            task_handle,
            Arc::clone(&engine),
            data_dir,
            cancel.clone(),
        )),
        Box::pin(dss_runtime::run_jobs(
            app.clone(),
            executor,
            cancel.clone(),
            prepare,
        )),
        Box::pin(dss_runtime::run_transfer_monitor(
            app.clone(),
            Arc::clone(&engine),
            cancel.clone(),
        )),
        Box::pin(dss_runtime::run_auto(app, cancel.clone())),
    ];
    let supervisor = tauri::async_runtime::spawn(dss_runtime::supervise(tasks));
    *lifecycle
        .tasks
        .lock()
        .unwrap_or_else(PoisonError::into_inner) = Some(supervisor);
    handle.manage(lifecycle);
    Ok(())
}

/// Forwards core notices to the webview. A lagging bridge tells the UI to refetch everything.
struct WebviewSink {
    handle: AppHandle,
}

impl dss_runtime::Sink for WebviewSink {
    fn notice(&self, notice: CoreNotice) {
        let notice = match notice {
            // The webview refetches the release either way; its search activity is part of the row.
            CoreNotice::ReleaseChanged {
                release,
                library_disk,
            } => match ipc::ipc_id(release) {
                Ok(release_id) => ipc::Notice::ReleaseChanged {
                    release: release_id,
                    library_disk,
                },
                Err(failure) => {
                    error!(
                        ?failure,
                        "a release id does not fit the IPC id; refreshing everything"
                    );
                    ipc::Notice::InvalidateAll
                }
            },
            CoreNotice::JobsChanged(id) => match ipc::ipc_id(id) {
                Ok(release) => ipc::Notice::ReleaseChanged {
                    release,
                    library_disk: false,
                },
                Err(failure) => {
                    error!(
                        ?failure,
                        "a release id does not fit the IPC id; refreshing everything"
                    );
                    ipc::Notice::InvalidateAll
                }
            },
            CoreNotice::EngineChanged => ipc::Notice::EngineChanged,
            CoreNotice::RankingChanged => ipc::Notice::RankingChanged,
            CoreNotice::SettingsChanged => ipc::Notice::SettingsChanged,
        };
        self.emit(&notice);
    }

    fn lost(&self) {
        self.emit(&ipc::Notice::InvalidateAll);
    }
}

impl WebviewSink {
    fn emit(&self, notice: &ipc::Notice) {
        if let Err(failure) = notice.emit(&self.handle) {
            warn!(%failure, "could not send a notice to the webview");
        }
    }
}

/// Cancels every background task and waits for the supervisor, so the bundled slskd gets its graceful stop.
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
