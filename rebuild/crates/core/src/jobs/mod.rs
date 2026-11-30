//! The durable job runtime: one table, one claim query, one runner. Job kinds' behavior lives with the
//! capability that owns them; this module only schedules.

pub(crate) mod failures;
mod kinds;
pub(crate) mod queue;
mod runner;

use std::error::Error;
use std::time::Duration;

use domain::JobPayload;

pub use failures::{JobFailure, RELEASE_LIMIT, for_release as failures_for_release};
pub use queue::Window;
pub use queue::{Claim, Gates};

pub(crate) use queue::{enqueue, withdraw};
pub use runner::{JobExecutor, Runner, RunnerConfig};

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
    /// 1 on the first run. Also the claim token: finishing a run that is no longer current is ignored.
    pub attempt: u32,
}

type Cause = Box<dyn Error + Send + Sync>;

#[derive(Debug, thiserror::Error)]
pub enum JobError {
    #[error("retry in {after:?}: {source}")]
    Retry {
        after: Duration,
        source: Cause,
        /// The run didn't reach Soulseek: give its attempt back so transient outages don't exhaust `max_attempts`.
        refund_attempt: bool,
    },
    #[error(transparent)]
    Permanent(Cause),
}

impl JobError {
    pub fn retry(after: Duration, cause: impl Into<Cause>) -> Self {
        Self::Retry {
            after,
            source: cause.into(),
            refund_attempt: false,
        }
    }

    pub fn retry_refunding(after: Duration, cause: impl Into<Cause>) -> Self {
        Self::Retry {
            after,
            source: cause.into(),
            refund_attempt: true,
        }
    }

    pub fn permanent(cause: impl Into<Cause>) -> Self {
        Self::Permanent(cause.into())
    }

    /// The message and every cause below it, for `jobs.last_error`.
    pub(crate) fn describe(&self) -> String {
        let mut text = self.to_string();
        let mut cause = match self {
            Self::Retry { source, .. } => source.source(),
            Self::Permanent(cause) => cause.source(),
        };
        while let Some(inner) = cause {
            text.push_str(": ");
            text.push_str(&inner.to_string());
            cause = inner.source();
        }
        text
    }
}

impl crate::App {
    /// Deletes failed jobs. History only: queued and running work is untouched.
    pub async fn clear_failed_jobs(&self) -> Result<u32, crate::store::StoreError> {
        self.writer()
            .call(|conn| queue::clear_failed(conn))
            .await
            .map_err(crate::store::StoreError::from)?
    }
}
