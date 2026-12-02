//! The daemon: one process owning the store, running the same loops as the desktop app, answering HTTP.

use std::future::IntoFuture as _;
use std::net::SocketAddr;
use std::sync::Arc;

use anyhow::Context as _;
use dss_core::clock::{Clock, SystemClock};
use dss_core::collection::HttpDiscogs;
use dss_core::engine::{EngineSlskd, Host, HttpConnect, run_engine};
use dss_core::secrets::SecretStore;
use dss_core::store::{Readers, Writer, open};
use dss_core::{App, Executor};
use dss_runtime::secrets::FileSecrets;
use dss_runtime::{Paths, Posture};
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;
use tracing::{info, warn};

use crate::args;
use crate::auth::Auth;
use crate::backup;
use crate::events::{self, BroadcastSink};
use crate::http::{self, Ctx, DaemonApi};
use crate::port::CheckedPort;

pub(crate) fn run(config: args::Serve) -> anyhow::Result<()> {
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .build()
        .context("starting the tokio runtime")?;
    runtime.block_on(serve(config))
}

async fn serve(config: args::Serve) -> anyhow::Result<()> {
    // Held until the process exits: the folder belongs to this daemon while it runs, and to nobody after.
    let _owner = dss_runtime::posture::claim(&config.data_dir, Posture::Daemon)
        .context("claiming the data folder")?;
    // The store, the secrets, the password hash and the log all live here: nobody else needs to read the folder.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        if let Err(error) =
            std::fs::set_permissions(&config.data_dir, std::fs::Permissions::from_mode(0o700))
        {
            warn!(%error, "could not restrict the data folder");
        }
    }
    let paths = Paths::daemon(&config.data_dir);
    if let Some(folder) = backup::before_migration(&paths.db(), &paths.data_dir().join("backups"))
        .context("backing up before migrating")?
    {
        info!(folder = %folder.display(), "backed the store up before migrating");
    }
    let (writer, _thread) = Writer::spawn(open(&paths.db()).context("opening the store")?)
        .context("starting the store writer")?;
    let clock: Arc<dyn Clock> = Arc::new(SystemClock);
    let secrets: Arc<dyn SecretStore> = Arc::new(FileSecrets::new(paths.data_dir()));
    let app = App::new(writer, Arc::clone(&clock), secrets).with_readers(Readers::new(&paths.db()));

    let discogs = Arc::new(HttpDiscogs::production(clock).context("building the Discogs client")?);
    let engine = Arc::new(EngineSlskd::default());
    let executor = Arc::new(Executor::new(
        app.clone(),
        Arc::clone(&discogs),
        Arc::clone(&engine),
    ));

    let auth = Auth::new(paths.data_dir());
    if config.bootstrap_admin
        && auth
            .bootstrap_admin()
            .context("creating the first sign-in account")?
    {
        info!(
            "created the default admin account; the browser forces a credential change before the app loads"
        );
    }
    anyhow::ensure!(
        auth.is_configured(),
        "no account yet: start with --bootstrap-admin for the first sign-in, open the daemon in a browser to \
         create one, or run `darksoulseekd passwd --data-dir {}`",
        paths.data_dir().display()
    );
    let api = DaemonApi {
        app: app.clone(),
        paths: paths.clone(),
        discogs: Arc::clone(&discogs),
        engine: Arc::clone(&engine),
        connect: HttpConnect,
        port: Arc::new(CheckedPort::new()),
    };
    let notices = events::channel();
    let router = http::router(Ctx::new(
        api,
        Arc::new(auth),
        notices.clone(),
        config.assets.clone(),
        config.trusted_proxies.clone(),
    ));

    let cancel = CancellationToken::new();
    // The daemon never spawns a sidecar: the engine is the box's own slskd, chosen in Settings. External mode
    // ignores the host, and the supervisor still watches the engine it names.
    let host = Host {
        binary: paths.data_dir().join("slskd"),
        app_dir: paths.data_dir().join("slskd"),
        spawn: false,
        parent: std::process::id(),
    };
    let tasks: Vec<dss_runtime::Task> = vec![
        Box::pin(dss_runtime::forward(
            app.clone(),
            Arc::new(BroadcastSink::new(notices.clone())),
            cancel.clone(),
        )),
        Box::pin({
            let app = app.clone();
            let engine = Arc::clone(&engine);
            let cancel = cancel.clone();
            async move {
                run_engine(app, host, HttpConnect, &engine, cancel).await;
            }
        }),
        Box::pin(dss_runtime::run_jobs(
            app.clone(),
            executor,
            cancel.clone(),
            async { false },
        )),
        Box::pin(dss_runtime::run_transfer_monitor(
            app.clone(),
            Arc::clone(&engine),
            cancel.clone(),
        )),
        Box::pin(dss_runtime::run_auto(app, cancel.clone())),
    ];
    let supervisor = tokio::spawn(dss_runtime::supervise(tasks));

    check_bind(config.bind, config.insecure).map_err(|reason| anyhow::anyhow!(reason))?;
    let listener = TcpListener::bind(config.bind)
        .await
        .with_context(|| format!("binding {}", config.bind))?;
    write_state(&paths, config.bind)?;
    info!(bind = %config.bind, "serving");

    // Peer addresses are needed so a forwarded scheme is believed only from the networks asked for.
    let server = axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown({
        let cancel = cancel.clone();
        async move { cancel.cancelled().await }
    })
    .into_future();
    tokio::pin!(server);
    let mut served = false;
    tokio::select! {
        result = &mut server => {
            served = true;
            result.context("serving")?;
        }
        () = shutdown_signal() => info!("signal received, stopping"),
    }
    cancel.cancel();
    // A browser holding the SSE stream never closes it by itself, and axum's graceful shutdown waits for every open
    // connection: without a bound, a restart with a tab open would hang forever. Close what is there, then stop.
    if !served {
        if let Ok(result) = tokio::time::timeout(SHUTDOWN_GRACE, &mut server).await {
            result.context("serving")?;
        } else {
            warn!("stopping with connections still open");
        }
    }
    if tokio::time::timeout(SHUTDOWN_GRACE, supervisor)
        .await
        .is_err()
    {
        warn!("a background task did not stop in time");
    }
    Ok(())
}

/// The state file `darksoulseekd health` reads to find a running daemon (pid, bind, version). There is no token:
/// sessions are cookies, and the CLI opens the store directly.
fn write_state(paths: &Paths, bind: SocketAddr) -> anyhow::Result<()> {
    #[derive(serde::Serialize)]
    struct State<'a> {
        pid: u32,
        bind: SocketAddr,
        version: &'a str,
    }

    let body = serde_json::to_vec_pretty(&State {
        pid: std::process::id(),
        bind,
        version: env!("CARGO_PKG_VERSION"),
    })?;
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        options.mode(0o600);
    }
    let mut file = options
        .open(paths.data_dir().join("daemon.json"))
        .context("writing the daemon state file")?;
    std::io::Write::write_all(&mut file, &body).context("writing the daemon state file")?;
    Ok(())
}

/// How long a shutdown may wait for open connections and tasks before stopping anyway.
const SHUTDOWN_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

/// A password over cleartext HTTP is a compromised password, so the only cleartext bind allowed is the loopback one.
/// Everything else needs a TLS proxy in front (bind 127.0.0.1) or an explicit `--insecure`.
fn check_bind(bind: SocketAddr, insecure: bool) -> Result<(), String> {
    if bind.ip().is_loopback() || insecure {
        return Ok(());
    }
    Err(format!(
        "refusing to listen on {bind}: the password would cross the network in cleartext.\n\
         Put a TLS proxy in front and bind 127.0.0.1, or pass --insecure to accept the risk."
    ))
}

/// Resolves on Ctrl-C or SIGTERM. A container sends the second; a person watching a terminal sends the first.
async fn shutdown_signal() {
    let interrupt = async {
        tokio::signal::ctrl_c().await.ok();
    };
    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut signal) => {
                signal.recv().await;
            }
            // No SIGTERM handler is unusual but not fatal: Ctrl-C still works, and a container's stop timeout
            // escalates to SIGKILL anyway.
            Err(error) => {
                tracing::error!(%error, "no SIGTERM handler");
                std::future::pending::<()>().await;
            }
        }
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();
    tokio::select! {
        () = interrupt => {}
        () = terminate => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_loopback_is_the_only_address_a_password_may_cross_in_cleartext() {
        assert!(check_bind("127.0.0.1:6767".parse().unwrap(), false).is_ok());
        assert!(check_bind("[::1]:6767".parse().unwrap(), false).is_ok());
    }

    #[test]
    fn a_public_address_is_refused_until_the_risk_is_named() {
        let refused = check_bind("0.0.0.0:6767".parse().unwrap(), false).expect_err("refused");
        assert!(refused.contains("cleartext"), "{refused}");
        assert!(refused.contains("--insecure"), "{refused}");
        assert!(check_bind("0.0.0.0:6767".parse().unwrap(), true).is_ok());
    }
}
