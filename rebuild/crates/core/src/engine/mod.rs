//! The download engine: the bundled slskd kept running while the app runs, or the user's own slskd, watched
//! until it is logged in to Soulseek.

mod client;
mod plan;
mod port_check;
#[cfg(unix)]
mod probe;
#[cfg(unix)]
mod sidecar;
mod spec;
mod state;
mod supervisor;

use std::time::Duration;

#[cfg(unix)]
use tokio::sync::watch;
#[cfg(unix)]
use tokio_util::sync::CancellationToken;

pub use reqwest::Url;

pub use self::client::{Connect, EngineSlskd, HttpConnect};
pub use self::plan::{EnginePlan, Host};
pub(crate) use self::plan::{EngineSecrets, plan};
pub use self::port_check::{PortCheck, PortProbe, PortProbeError};
#[cfg(unix)]
pub use self::sidecar::{STOP_GRACE, Sidecar, SidecarError};
pub use self::spec::{
    BUNDLED_PORTS, LISTEN_PORT, Ports, SidecarSpec, SoulseekAccount, refused_folders,
};
pub use self::state::{EngineState, Missing, Severity, StatusLine};
pub use self::supervisor::{run_engine, run_plan, set_startup_grace};
#[cfg(unix)]
use crate::clock::Clock;

#[cfg(unix)]
const FIRST_BACKOFF: Duration = Duration::from_secs(1);
#[cfg(unix)]
const MAX_BACKOFF: Duration = Duration::from_mins(1);
/// A run this long counts as healthy, so the next crash starts the backoff over.
#[cfg(unix)]
const STABLE_RUN: Duration = Duration::from_mins(1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarStatus {
    Starting,
    Up,
    Down {
        problem: SidecarProblem,
        retry_in: Duration,
    },
    Stopped,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarProblem {
    AlreadyRunning,
    PortTaken,
    FoldersRefused(Vec<String>),
    Stopped(String),
}

#[cfg(unix)]
impl From<SidecarError> for SidecarProblem {
    fn from(error: SidecarError) -> Self {
        match error {
            SidecarError::AlreadyRunning => Self::AlreadyRunning,
            SidecarError::PortTaken => Self::PortTaken,
            SidecarError::ExitedEarly { ref output, .. } => {
                let lines = refused_folders(output);
                if lines.is_empty() {
                    Self::Stopped(error.to_string())
                } else {
                    Self::FoldersRefused(lines)
                }
            }
            SidecarError::Spawn(_) | SidecarError::NotAnswering => Self::Stopped(error.to_string()),
        }
    }
}

impl From<&SidecarStatus> for EngineState {
    fn from(status: &SidecarStatus) -> Self {
        match status {
            SidecarStatus::Starting | SidecarStatus::Up => Self::Starting,
            SidecarStatus::Down { problem, retry_in } => match problem {
                SidecarProblem::AlreadyRunning => Self::AnotherSlskdRunning,
                SidecarProblem::PortTaken => Self::PortTaken { port: LISTEN_PORT },
                SidecarProblem::FoldersRefused(lines) => Self::FoldersRefused {
                    lines: lines.clone(),
                },
                SidecarProblem::Stopped(reason) => Self::Crashed {
                    reason: reason.clone(),
                    retry_in: *retry_in,
                },
            },
            SidecarStatus::Stopped => Self::Stopped,
        }
    }
}

/// Keeps slskd running until `stop` is cancelled, restarting it with backoff when it exits or fails to start.
#[cfg(unix)]
pub async fn supervise(
    spec: SidecarSpec,
    clock: &dyn Clock,
    status: watch::Sender<SidecarStatus>,
    stop: CancellationToken,
) {
    let mut backoff = FIRST_BACKOFF;
    loop {
        status.send_replace(SidecarStatus::Starting);
        let started_at = clock.now();
        let problem = tokio::select! {
            () = stop.cancelled() => break,
            started = Sidecar::start(&spec, clock) => match started {
                Ok(mut sidecar) => {
                    status.send_replace(SidecarStatus::Up);
                    tokio::select! {
                        () = stop.cancelled() => {
                            sidecar.stop(clock).await;
                            break;
                        }
                        exited = sidecar.exited() => SidecarProblem::Stopped(match exited {
                            Ok(code) => format!("slskd exited ({code})"),
                            Err(error) => format!("lost track of slskd: {error}"),
                        }),
                    }
                }
                Err(error) => error.into(),
            },
        };
        if clock.now() >= started_at.plus(STABLE_RUN) {
            backoff = FIRST_BACKOFF;
        }
        tracing::warn!(?problem, retry_in = ?backoff, "slskd is down");
        status.send_replace(SidecarStatus::Down {
            problem,
            retry_in: backoff,
        });
        tokio::select! {
            () = stop.cancelled() => break,
            () = clock.sleep_until(clock.now().plus(backoff)) => {}
        }
        backoff = (backoff * 2).min(MAX_BACKOFF);
    }
    status.send_replace(SidecarStatus::Stopped);
}
