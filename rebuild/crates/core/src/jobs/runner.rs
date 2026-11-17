use std::collections::HashMap;
use std::future::{Future, pending};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Notify;
use tokio::task::{self, JoinError, JoinSet};
use tokio_util::sync::CancellationToken;
use tracing::{error, warn};

use super::queue::{self, Claim};
use super::{ClaimedJob, JobError, JobId};
use crate::clock::Clock;
use crate::store::{StoreError, Writer, WriterError};

/// Runs one claimed job: the I/O, then the resulting observation back through `handle`. Must be idempotent,
/// since a job whose lease expires mid-run (crash, quit) runs again.
pub trait JobExecutor: Send + Sync + 'static {
    fn execute(&self, job: ClaimedJob) -> impl Future<Output = Result<(), JobError>> + Send;
}

#[derive(Debug, Clone)]
pub struct RunnerConfig {
    /// How long a claimed job is considered alive before it is run again.
    pub lease: Duration,
    /// On shutdown, how long running jobs may finish before they are abandoned to their leases.
    pub shutdown_grace: Duration,
}

impl Default for RunnerConfig {
    fn default() -> Self {
        Self {
            lease: Duration::from_mins(5),
            shutdown_grace: Duration::from_secs(5),
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum RunnerError {
    #[error(transparent)]
    Writer(#[from] WriterError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

#[derive(Debug)]
pub struct Runner<E> {
    writer: Writer,
    clock: Arc<dyn Clock>,
    wake: Arc<Notify>,
    executor: Arc<E>,
    config: RunnerConfig,
}

impl<E: JobExecutor> Runner<E> {
    pub fn new(
        writer: Writer,
        clock: Arc<dyn Clock>,
        wake: Arc<Notify>,
        executor: Arc<E>,
        config: RunnerConfig,
    ) -> Self {
        Self {
            writer,
            clock,
            wake,
            executor,
            config,
        }
    }

    pub async fn claim(&self) -> Result<Claim, RunnerError> {
        let now = self.clock.now();
        let lease = self.config.lease;
        Ok(self
            .writer
            .call(move |conn| queue::claim(conn, now, lease, true))
            .await??)
    }

    pub async fn finish(
        &self,
        id: JobId,
        outcome: Result<(), JobError>,
    ) -> Result<(), RunnerError> {
        let now = self.clock.now();
        self.writer
            .call(move |conn| queue::finish(conn, id, outcome, now))
            .await??;
        Ok(())
    }

    /// Claims one due job and runs it to completion. `None` when nothing may run now.
    pub async fn run_one(&self) -> Result<Option<JobId>, RunnerError> {
        let Claim::Job(job) = self.claim().await? else {
            return Ok(None);
        };
        let id = job.id;
        let executor = Arc::clone(&self.executor);
        let outcome = tokio::spawn(async move { executor.execute(job).await }).await;
        self.finish(id, outcome.unwrap_or_else(|error| Err(panicked(&error))))
            .await?;
        Ok(Some(id))
    }

    /// Runs due jobs one at a time until none may run. Time does not move; tests advance the clock.
    pub async fn run_until_idle(&self) -> Result<Vec<JobId>, RunnerError> {
        let mut ran = Vec::new();
        while let Some(id) = self.run_one().await? {
            ran.push(id);
        }
        Ok(ran)
    }

    /// The app's runner: runs every job that may run, concurrently, and sleeps until a job is enqueued or
    /// finishes, the next one falls due, or `cancel` fires. Never polls.
    pub async fn run(&self, cancel: CancellationToken) -> Result<(), RunnerError> {
        let mut running = JoinSet::new();
        let mut jobs: HashMap<task::Id, JobId> = HashMap::new();
        loop {
            let next_due = loop {
                match self.claim().await? {
                    Claim::Job(job) => {
                        let id = job.id;
                        let executor = Arc::clone(&self.executor);
                        let task = running.spawn(async move { executor.execute(job).await });
                        jobs.insert(task.id(), id);
                    }
                    Claim::Idle { next_due } => break next_due,
                }
            };
            let due = async {
                match next_due {
                    Some(at) => self.clock.sleep_until(at).await,
                    None => pending().await,
                }
            };
            tokio::select! {
                () = cancel.cancelled() => break,
                () = self.wake.notified() => {}
                () = due => {}
                Some(done) = running.join_next_with_id() => self.settle(done, &mut jobs).await?,
            }
        }
        self.shut_down(running, jobs).await
    }

    async fn shut_down(
        &self,
        mut running: JoinSet<Result<(), JobError>>,
        mut jobs: HashMap<task::Id, JobId>,
    ) -> Result<(), RunnerError> {
        while let Some(done) = running.try_join_next_with_id() {
            self.settle(done, &mut jobs).await?;
        }
        let deadline = self.clock.now().plus(self.config.shutdown_grace);
        let drain = async {
            while let Some(done) = running.join_next_with_id().await {
                self.settle(done, &mut jobs).await?;
            }
            Ok::<_, RunnerError>(())
        };
        tokio::select! {
            result = drain => result?,
            () = self.clock.sleep_until(deadline) => {
                warn!(abandoned = jobs.len(), "shutdown grace over; leases will re-run the rest");
            }
        }
        running.abort_all();
        Ok(())
    }

    async fn settle(
        &self,
        done: Result<(task::Id, Result<(), JobError>), JoinError>,
        jobs: &mut HashMap<task::Id, JobId>,
    ) -> Result<(), RunnerError> {
        let (task, outcome) = match done {
            Ok((task, outcome)) => (task, outcome),
            Err(error) if error.is_panic() => (error.id(), Err(panicked(&error))),
            Err(error) => {
                jobs.remove(&error.id());
                return Ok(());
            }
        };
        let Some(id) = jobs.remove(&task) else {
            return Ok(());
        };
        match &outcome {
            Ok(()) => {}
            Err(failure @ JobError::Retry { .. }) => warn!(job = id.0, %failure, "job will retry"),
            Err(failure @ JobError::Permanent(_)) => error!(job = id.0, %failure, "job failed"),
        }
        self.finish(id, outcome).await
    }
}

fn panicked(error: &JoinError) -> JobError {
    JobError::Permanent(format!("panicked: {error}"))
}
