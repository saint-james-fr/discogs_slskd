//! The long-lived loops every posture runs: the job runner, the transfer monitor, the auto stages, and the
//! supervisor that owns them so a shell only has to cancel one token and wait once.

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use dss_core::App;
use dss_core::auto_hunt::LiveAuto;
use dss_core::collection::Discogs;
use dss_core::jobs::{Origin, RunnerConfig};
use dss_core::slskd::Slskd;
use dss_core::transfer::{POLL_INTERVAL, tick as transfer_monitor_tick};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;
use tracing::{error, warn};

/// How often the auto stages take a turn. Slower than the transfer monitor: it only enqueues, and a pass that finds
/// nothing to do costs one read.
const AUTO_INTERVAL: std::time::Duration = std::time::Duration::from_secs(30);

/// One background task. Boxed so a shell can hand a mixed list to [`supervise`].
pub type Task = Pin<Box<dyn Future<Output = ()> + Send + 'static>>;

/// Runs every task until each one returns, which on shutdown means after the cancel token fired. A task that panics
/// is logged and does not take the others down.
pub async fn supervise(tasks: Vec<Task>) {
    let mut set = JoinSet::new();
    for task in tasks {
        set.spawn(task);
    }
    while let Some(done) = set.join_next().await {
        if let Err(failure) = done {
            error!(%failure, "a background task stopped");
        }
    }
}

/// Waits for the shell's preparation (onboarding, import), queues the launch sync, then runs jobs until shutdown.
///
/// `prepare` returns whether it just onboarded: onboarding already queued the full sync, so an incremental one on
/// top would only repeat it.
pub async fn run_jobs<D, S>(
    app: App,
    executor: Arc<dss_core::Executor<D, S>>,
    cancel: CancellationToken,
    prepare: impl Future<Output = bool> + Send,
) where
    D: Discogs,
    S: Slskd,
{
    let just_onboarded = prepare.await;
    if !just_onboarded && let Err(failure) = app.on_launch().await {
        error!(%failure, "queuing the launch sync failed");
    }
    let runner = app.runner(executor, RunnerConfig::default());
    if let Err(failure) = runner.run(cancel).await {
        error!(%failure, "the job runner stopped");
    }
}

/// Polls the engine for transfer progress at a steady interval. Each tick is one whole wave: the monitor reads every
/// active transfer and settles what moved.
pub async fn run_transfer_monitor<S: Slskd>(app: App, slskd: Arc<S>, cancel: CancellationToken) {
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
pub async fn run_auto(app: App, cancel: CancellationToken) {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn supervise_waits_for_every_task_after_the_cancel() {
        let cancel = CancellationToken::new();
        let done = Arc::new(AtomicUsize::new(0));
        let task = |token: CancellationToken, done: Arc<AtomicUsize>| -> Task {
            Box::pin(async move {
                token.cancelled().await;
                done.fetch_add(1, Ordering::SeqCst);
            })
        };
        let tasks = vec![
            task(cancel.clone(), Arc::clone(&done)),
            task(cancel.clone(), Arc::clone(&done)),
        ];

        let supervisor = tokio::spawn(supervise(tasks));
        cancel.cancel();
        supervisor.await.expect("the supervisor joins cleanly");

        assert_eq!(
            done.load(Ordering::SeqCst),
            2,
            "both tasks finished before it returned"
        );
    }
}
