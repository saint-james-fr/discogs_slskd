use std::collections::HashMap;
use std::future::{Future, pending};
use std::sync::Arc;
use std::time::Duration;

use domain::schedule::Zone;
use domain::{ReleaseId, Timestamp};
use tokio::sync::watch;
use tokio::task::{self, JoinError, JoinSet};
use tokio_util::sync::CancellationToken;
use tracing::{error, warn};

use super::kinds::shown_on;
use super::queue::{self, Claim};
use super::{ClaimedJob, JobError, JobId};
use crate::app::Announcer;
use crate::clock::Clock;
use crate::engine::EngineState;
use crate::store::{StoreError, Writer, WriterError};

/// Runs one claimed job: the I/O, then the resulting observation back through `handle`. Must be idempotent,
/// since a job whose lease expires mid-run (crash, quit) runs again.
///
/// Every `JobPayload` arm is dispatched from the `App` executor implementation (architecture review #8.6).
pub trait JobExecutor: Send + Sync + 'static {
    fn execute(&self, job: ClaimedJob) -> impl Future<Output = Result<(), JobError>> + Send;
}

#[derive(Debug, Clone)]
pub struct RunnerConfig {
    /// How long a claimed run is considered alive without renewal. The runner renews its runs at half this.
    pub lease: Duration,
    /// On shutdown, how long running jobs may finish before they are stopped and handed back to the queue.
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

/// After a store error that isn't fatal, wait this long before claiming again.
const STORE_BACKOFF: Duration = Duration::from_secs(1);

type Outcome = Result<(), JobError>;

/// Runs in flight: the tasks, and which job run each one is.
#[derive(Default)]
struct Runs {
    tasks: JoinSet<Outcome>,
    jobs: HashMap<task::Id, Run>,
}

#[derive(Debug, Clone, Copy)]
struct Run {
    id: JobId,
    attempt: u32,
    /// Announced when the run starts and ends.
    shown_on: Option<ReleaseId>,
}

impl Runs {
    fn keys(&self) -> Vec<(JobId, u32)> {
        self.jobs
            .values()
            .map(|run| (run.id, run.attempt))
            .collect()
    }
}

#[derive(Debug)]
pub struct Runner<E> {
    writer: Writer,
    clock: Arc<dyn Clock>,
    announcer: Announcer,
    executor: Arc<E>,
    config: RunnerConfig,
    /// Whether slskd is ready; a change wakes the runner.
    engine: watch::Receiver<EngineState>,
    /// The machine's local calendar, for the automation window (S11).
    zone: Arc<dyn Zone>,
}

impl<E: JobExecutor> Runner<E> {
    pub(crate) fn new(
        writer: Writer,
        clock: Arc<dyn Clock>,
        announcer: Announcer,
        executor: Arc<E>,
        config: RunnerConfig,
        engine: watch::Receiver<EngineState>,
        zone: Arc<dyn Zone>,
    ) -> Self {
        Self {
            writer,
            clock,
            announcer,
            executor,
            config,
            engine,
            zone,
        }
    }

    pub async fn claim(&self) -> Result<Claim, StoreError> {
        let now = self.clock.now();
        let lease = self.config.lease;
        let engine_ready = self.engine.borrow().is_ready();
        let zone = Arc::clone(&self.zone);
        self.writer
            .call(move |conn| {
                let window = crate::schedule::window(conn, now, &*zone)?;
                queue::claim(conn, now, lease, window.gates(engine_ready), window)
            })
            .await?
    }

    /// Claims one due job and runs it to completion. `None` when nothing may run now.
    pub async fn run_one(&self) -> Result<Option<JobId>, StoreError> {
        let Claim::Job(job) = self.claim().await? else {
            return Ok(None);
        };
        let id = job.id;
        let mut runs = Runs::default();
        self.spawn(&mut runs, job);
        if let Some(done) = runs.tasks.join_next_with_id().await {
            self.settle(&mut runs, done).await?;
        }
        Ok(Some(id))
    }

    /// Runs due jobs one at a time until none may run. Time does not move; tests advance the clock.
    pub async fn run_until_idle(&self) -> Result<Vec<JobId>, StoreError> {
        let mut ran = Vec::new();
        while let Some(id) = self.run_one().await? {
            ran.push(id);
        }
        Ok(ran)
    }

    /// The app's runner: runs every job that may run, concurrently, and sleeps until a job is enqueued or
    /// finishes, the next one falls due, its runs' leases need renewing, the engine comes or goes, or `cancel`
    /// fires. Never polls. A store error backs off and tries again; only a stopped writer ends it.
    pub async fn run(&self, cancel: CancellationToken) -> Result<(), StoreError> {
        let mut runs = Runs::default();
        let mut engine = self.engine.clone();
        let mut renew_at: Option<Timestamp> = None;
        loop {
            let next_due = match self.start_due(&mut runs).await {
                Ok(next_due) => next_due,
                Err(error) if is_fatal(&error) => return Err(error),
                Err(error) => {
                    error!(%error, "claiming jobs failed; trying again shortly");
                    Some(self.clock.now().plus(STORE_BACKOFF))
                }
            };
            renew_at = match (runs.jobs.is_empty(), renew_at) {
                (true, _) => None,
                (false, None) => Some(self.clock.now().plus(self.config.lease / 2)),
                (false, at @ Some(_)) => at,
            };
            let wake_at = [next_due, renew_at].into_iter().flatten().min();
            let sleep = async {
                match wake_at {
                    Some(at) => self.clock.sleep_until(at).await,
                    None => pending().await,
                }
            };
            tokio::select! {
                () = cancel.cancelled() => break,
                () = self.announcer.job_enqueued() => {}
                Ok(()) = engine.changed() => {}
                () = sleep => {
                    let now = self.clock.now();
                    if renew_at.is_some_and(|at| at <= now) {
                        self.renew(&runs, now).await?;
                        renew_at = Some(now.plus(self.config.lease / 2));
                    }
                }
                Some(done) = runs.tasks.join_next_with_id() => {
                    if let Err(error) = self.settle(&mut runs, done).await {
                        if is_fatal(&error) {
                            return Err(error);
                        }
                        error!(%error, "recording a finished job failed; its lease will run it again");
                    }
                }
            }
        }
        self.shut_down(runs).await
    }

    /// Starts every job that may run now. Returns when the next one falls due.
    async fn start_due(&self, runs: &mut Runs) -> Result<Option<Timestamp>, StoreError> {
        loop {
            match self.claim().await? {
                Claim::Job(job) => self.spawn(runs, job),
                Claim::Idle { next_due } => return Ok(next_due),
            }
        }
    }

    fn spawn(&self, runs: &mut Runs, job: ClaimedJob) {
        let run = Run {
            id: job.id,
            attempt: job.attempt,
            shown_on: shown_on(&job.payload),
        };
        if let Some(release) = run.shown_on {
            self.announcer.jobs_changed(release);
        }
        let executor = Arc::clone(&self.executor);
        let task = runs.tasks.spawn(async move { executor.execute(job).await });
        runs.jobs.insert(task.id(), run);
    }

    /// Records a run that ended. A panic fails only its job; a task stopped at shutdown records nothing.
    async fn settle(
        &self,
        runs: &mut Runs,
        done: Result<(task::Id, Outcome), JoinError>,
    ) -> Result<(), StoreError> {
        let (task, outcome) = match done {
            Ok((task, outcome)) => (task, outcome),
            Err(error) if error.is_panic() => (
                error.id(),
                Err(JobError::permanent(format!("panicked: {error}"))),
            ),
            Err(error) => {
                runs.jobs.remove(&error.id());
                return Ok(());
            }
        };
        let Some(Run {
            id,
            attempt,
            shown_on,
        }) = runs.jobs.remove(&task)
        else {
            return Ok(());
        };
        match &outcome {
            Ok(()) => {}
            Err(failure @ JobError::Retry { .. }) => warn!(job = id.0, %failure, "job will retry"),
            Err(failure @ JobError::Permanent(_)) => error!(job = id.0, %failure, "job failed"),
        }
        let now = self.clock.now();
        self.writer
            .call(move |conn| queue::finish(conn, id, attempt, outcome, now))
            .await??;
        if let Some(release) = shown_on {
            self.announcer.jobs_changed(release);
        }
        Ok(())
    }

    async fn renew(&self, runs: &Runs, now: Timestamp) -> Result<(), StoreError> {
        let keys = runs.keys();
        let lease_until = now.plus(self.config.lease);
        let renewed = self
            .writer
            .call(move |conn| queue::renew(conn, &keys, lease_until))
            .await
            .map_err(StoreError::from)
            .and_then(|result| result);
        match renewed {
            Err(error) if is_fatal(&error) => Err(error),
            Err(error) => {
                error!(%error, "renewing job leases failed; trying again at the next renewal");
                Ok(())
            }
            Ok(()) => Ok(()),
        }
    }

    async fn shut_down(&self, mut runs: Runs) -> Result<(), StoreError> {
        while let Some(done) = runs.tasks.try_join_next_with_id() {
            self.settle(&mut runs, done).await?;
        }
        let deadline = self.clock.now().plus(self.config.shutdown_grace);
        let drain = async {
            while let Some(done) = runs.tasks.join_next_with_id().await {
                self.settle(&mut runs, done).await?;
            }
            Ok::<_, StoreError>(())
        };
        tokio::select! {
            result = drain => return result,
            () = self.clock.sleep_until(deadline) => {}
        }
        runs.tasks.abort_all();
        let abandoned = runs.keys();
        warn!(
            abandoned = abandoned.len(),
            "shutdown grace over; stopped jobs go back to the queue"
        );
        self.writer
            .call(move |conn| queue::release(conn, &abandoned))
            .await?
    }
}

fn is_fatal(error: &StoreError) -> bool {
    matches!(error, StoreError::Writer(WriterError::Stopped))
}
