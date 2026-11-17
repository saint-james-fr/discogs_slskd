use std::sync::Arc;
use std::time::Duration;

use domain::{Input, JobPayload};

use crate::App;
use crate::collection::Discogs;
use crate::jobs::{ClaimedJob, JobError, JobExecutor};
use crate::release::HandleError;

/// The slskd jobs (`ReleaseSearch`, `CancelTransfers`) until the slskd port replaces this in M2.
pub trait EngineJobs: Send + Sync + 'static {
    fn run(&self, job: ClaimedJob) -> impl Future<Output = Result<(), JobError>> + Send;
}

/// Runs every job kind against the ports: the one place a payload meets I/O. A job's result goes back
/// through `handle`, which decides against the state at that time.
#[derive(Debug)]
pub struct Executor<D, E> {
    app: App,
    discogs: Arc<D>,
    engine: Arc<E>,
}

/// How long a job waits after the store failed under it.
const STORE_RETRY: Duration = Duration::from_secs(30);

impl<D: Discogs, E: EngineJobs> Executor<D, E> {
    pub fn new(app: App, discogs: Arc<D>, engine: Arc<E>) -> Self {
        Self {
            app,
            discogs,
            engine,
        }
    }
}

impl<D: Discogs, E: EngineJobs> JobExecutor for Executor<D, E> {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        match &job.payload {
            JobPayload::FetchRelease { release, discogs } => {
                let fetched = self.discogs.release(*discogs).await?;
                self.app
                    .handle(
                        *release,
                        Input::ReleaseFetched(Box::new(fetched)),
                        job.origin,
                    )
                    .await
                    .map_err(handle_failure)
            }
            JobPayload::ReleaseSearch { .. } | JobPayload::CancelTransfers { .. } => {
                self.engine.run(job).await
            }
        }
    }
}

fn handle_failure(error: HandleError) -> JobError {
    match error {
        HandleError::Store(_) => JobError::retry(STORE_RETRY, error),
        HandleError::Rejected(_) | HandleError::UnknownRelease(_) => JobError::permanent(error),
    }
}
