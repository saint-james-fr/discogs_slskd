//! The durable job runtime: one table, one claim query, one runner. Job kinds' behavior lives with the
//! capability that owns them; this module only schedules.

mod kinds;
mod queue;
mod runner;

use std::time::Duration;

use domain::JobPayload;

pub use queue::{Claim, claim, enqueue, finish, requeue_expired};
pub use runner::{JobExecutor, Runner, RunnerConfig, RunnerError};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct JobId(pub i64);

/// Who asked. Orders the claim (user first) and decides whether the schedule window applies (S11).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Origin {
    User,
    Auto,
    Background,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClaimedJob {
    pub id: JobId,
    pub payload: JobPayload,
    pub origin: Origin,
    /// 1 on the first run.
    pub attempt: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum JobError {
    #[error("retry in {after:?}: {reason}")]
    Retry { after: Duration, reason: String },
    #[error("{0}")]
    Permanent(String),
}
