//! The download engine: the bundled slskd, kept running while the app runs.

mod probe;
mod sidecar;

use std::time::Duration;

use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

pub use self::sidecar::{Ports, STOP_GRACE, Sidecar, SidecarError, SidecarSpec, SoulseekAccount};
use crate::clock::Clock;

const FIRST_BACKOFF: Duration = Duration::from_secs(1);
const MAX_BACKOFF: Duration = Duration::from_mins(1);
/// A run this long counts as healthy, so the next crash starts the backoff over.
const STABLE_RUN: Duration = Duration::from_mins(1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EngineStatus {
    Starting,
    Up,
    Down { reason: String, retry_in: Duration },
    Stopped,
}

/// Keeps slskd running until `stop` is cancelled, restarting it with backoff when it exits or fails to start.
pub async fn supervise(
    spec: SidecarSpec,
    clock: &dyn Clock,
    status: watch::Sender<EngineStatus>,
    stop: CancellationToken,
) {
    let mut backoff = FIRST_BACKOFF;
    loop {
        status.send_replace(EngineStatus::Starting);
        let started_at = clock.now();
        let reason = tokio::select! {
            () = stop.cancelled() => break,
            started = Sidecar::start(&spec, clock) => match started {
                Ok(mut sidecar) => {
                    status.send_replace(EngineStatus::Up);
                    tokio::select! {
                        () = stop.cancelled() => {
                            sidecar.stop(clock).await;
                            break;
                        }
                        exited = sidecar.exited() => match exited {
                            Ok(code) => format!("slskd exited ({code})"),
                            Err(error) => format!("lost track of slskd: {error}"),
                        },
                    }
                }
                Err(error) => error.to_string(),
            },
        };
        if clock.now() >= started_at.plus(STABLE_RUN) {
            backoff = FIRST_BACKOFF;
        }
        tracing::warn!(%reason, retry_in = ?backoff, "slskd is down");
        status.send_replace(EngineStatus::Down {
            reason,
            retry_in: backoff,
        });
        tokio::select! {
            () = stop.cancelled() => break,
            () = clock.sleep_until(clock.now().plus(backoff)) => {}
        }
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
    status.send_replace(EngineStatus::Stopped);
}
