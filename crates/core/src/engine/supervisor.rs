//! Runs what the settings ask for and keeps `App`'s engine state current. A settings change stops the current
//! plan (the sidecar gets its graceful stop) and starts the new one.

use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::Duration;

#[cfg(unix)]
use reqwest::Url;
#[cfg(unix)]
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use domain::Timestamp;

use super::client::{Connect, EngineSlskd};
use super::plan::{EnginePlan, Host};
use super::state::EngineState;
#[cfg(unix)]
use super::{SidecarSpec, SidecarStatus, supervise};
use crate::app::App;
use crate::slskd::Slskd;
#[cfg(unix)]
use crate::slskd::SlskdApiKey;

/// How often a running slskd is asked whether it is still logged in.
const LINK_POLL: Duration = Duration::from_secs(5);

/// How long a failing link reads as "Starting" at launch, so a cold slskd (boot + sign-in takes seconds) never
/// flashes "not connected".
static STARTUP_GRACE: LazyLock<Mutex<Duration>> =
    LazyLock::new(|| Mutex::new(Duration::from_secs(20)));

/// `Duration::ZERO` turns the startup grace off: a test that wants an immediate failure says so.
pub fn set_startup_grace(grace: Duration) {
    *STARTUP_GRACE.lock().unwrap_or_else(PoisonError::into_inner) = grace;
}

/// Until `cancel`: reads the plan, runs it, and starts over when an engine setting changes. A deliberate stop from
/// the menu pauses it instead of changing a setting, so starting again runs the same plan (story 2.3).
pub async fn run_engine<C: Connect>(
    app: App,
    host: Host,
    connect: C,
    client: &EngineSlskd<C::Client>,
    cancel: CancellationToken,
) {
    let mut paused = app.watch_engine_paused();
    loop {
        if *paused.borrow_and_update() {
            client.clear();
            app.set_engine_state(EngineState::Stopped);
            tokio::select! {
                () = cancel.cancelled() => break,
                _ = paused.changed() => continue,
            }
        }
        let mut settings = app.engine_settings();
        settings.mark_unchanged();
        let stop = cancel.child_token();
        let run = async {
            match app.engine_plan(&host).await {
                Ok(plan) => run_plan(&app, plan, &connect, client, stop.clone()).await,
                Err(error) => {
                    app.set_engine_state(EngineState::Unreachable {
                        reason: error.to_string(),
                    });
                    stop.cancelled().await;
                }
            }
        };
        tokio::pin!(run);
        tokio::select! {
            () = &mut run => {}
            changed = settings.changed() => {
                stop.cancel();
                run.await;
                if changed.is_err() {
                    break;
                }
            }
            changed = paused.changed() => {
                stop.cancel();
                run.await;
                if changed.is_err() {
                    break;
                }
            }
        }
        if cancel.is_cancelled() {
            break;
        }
    }
    client.clear();
    app.set_engine_state(EngineState::Stopped);
}

/// Runs one plan until `stop`, then leaves the client pointing nowhere.
pub async fn run_plan<C: Connect>(
    app: &App,
    plan: EnginePlan,
    connect: &C,
    client: &EngineSlskd<C::Client>,
    stop: CancellationToken,
) {
    match plan {
        EnginePlan::NotSetUp(missing) => {
            client.clear();
            app.set_engine_state(EngineState::NotSetUp(missing));
            stop.cancelled().await;
        }
        EnginePlan::External { url, api_key } => match connect.connect(&url, &api_key) {
            Ok(slskd) => {
                client.set(slskd);
                watch_link(app, client, &stop).await;
            }
            Err(error) => {
                app.set_engine_state(EngineState::of_error(&error));
                stop.cancelled().await;
            }
        },
        EnginePlan::Bundled(spec) => run_bundled(app, spec, connect, client, &stop).await,
    }
    client.clear();
}

/// Asks slskd for its link every `LINK_POLL` until `stop`. `STARTUP_GRACE` covers a brand-new slskd (it boots
/// before its API and its account may still be signing in); `RECONNECT_GRACE` covers a link that was up and is
/// signing back in, which is not an error to show the user.
async fn watch_link<S: Slskd>(app: &App, client: &EngineSlskd<S>, stop: &CancellationToken) {
    let clock = Arc::clone(app.clock());
    let started = clock.now();
    let mut ever_ready = false;
    loop {
        let state = match client.server().await {
            Ok(status) => EngineState::of_link(&status),
            Err(error) => EngineState::of_error(&error),
        };
        ever_ready |= state.is_ready();
        let state = grace(state, started, ever_ready, clock.now());
        app.set_engine_state(state);
        tokio::select! {
            () = stop.cancelled() => return,
            () = clock.sleep_until(clock.now().plus(LINK_POLL)) => {}
        }
    }
}

/// The startup grace. A failure in the first `STARTUP_GRACE` reads as `Starting` ("Starting Soulseek…"), so the
/// app does not shout "not connected" while slskd is still booting and signing in. Once the link has been up, a
/// drop is slskd reconnecting and is reported as such immediately.
fn grace(state: EngineState, started: Timestamp, ever_ready: bool, now: Timestamp) -> EngineState {
    let startup_failed = matches!(
        state,
        EngineState::NotSignedIn { .. } | EngineState::Unreachable { .. }
    );
    let grace_ms = i64::try_from(startup_grace().as_millis()).unwrap_or(i64::MAX);
    let within_grace = now.0.saturating_sub(started.0) < grace_ms;
    if !ever_ready && startup_failed && within_grace {
        return EngineState::Starting;
    }
    state
}

fn startup_grace() -> Duration {
    *STARTUP_GRACE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The sidecar under `supervise`; its API is watched like an external slskd while it is up.
#[cfg(unix)]
async fn run_bundled<C: Connect>(
    app: &App,
    spec: SidecarSpec,
    connect: &C,
    client: &EngineSlskd<C::Client>,
    stop: &CancellationToken,
) {
    let api_key = SlskdApiKey::new(spec.api_key.clone());
    let url = match Url::parse(&format!("http://127.0.0.1:{}", spec.ports.http)) {
        Ok(url) => url,
        Err(error) => {
            app.set_engine_state(EngineState::Unreachable {
                reason: error.to_string(),
            });
            stop.cancelled().await;
            return;
        }
    };
    let (sender, mut status) = watch::channel(SidecarStatus::Stopped);
    let clock = Arc::clone(app.clock());
    let follow = async {
        loop {
            let current = status.borrow_and_update().clone();
            if current == SidecarStatus::Up {
                match connect.connect(&url, &api_key) {
                    Ok(slskd) => {
                        client.set(slskd);
                        tokio::select! {
                            () = watch_link(app, client, stop) => {}
                            _ = status.changed() => {}
                        }
                        client.clear();
                        if stop.is_cancelled() {
                            // `supervise` is stopping slskd and ends the select below.
                            std::future::pending::<()>().await;
                        }
                        continue;
                    }
                    Err(error) => app.set_engine_state(EngineState::of_error(&error)),
                }
            } else {
                client.clear();
                app.set_engine_state(EngineState::from(&current));
            }
            if status.changed().await.is_err() {
                std::future::pending::<()>().await;
            }
        }
    };
    tokio::select! {
        () = supervise(spec, clock.as_ref(), sender, stop.clone()) => {}
        () = follow => {}
    }
    app.set_engine_state(EngineState::Stopped);
}

#[cfg(not(unix))]
async fn run_bundled<C: Connect>(
    app: &App,
    _spec: super::SidecarSpec,
    _connect: &C,
    _client: &EngineSlskd<C::Client>,
    stop: &CancellationToken,
) {
    app.set_engine_state(EngineState::Unreachable {
        reason: "the bundled slskd does not run on this platform yet".to_owned(),
    });
    stop.cancelled().await;
}
