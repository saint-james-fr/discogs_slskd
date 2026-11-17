use std::sync::Arc;
use std::time::Duration;

use domain::{Input, JobPayload};

use crate::App;
use crate::collection::{Discogs, DiscogsError, DiscogsToken, SyncRun};
use crate::jobs::{ClaimedJob, JobError, JobExecutor};
use crate::release::HandleError;
use crate::settings::read_settings;
use crate::store::StoreError;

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

/// How long a job waits after the store or the keychain failed under it.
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

impl<D: Discogs, E: EngineJobs> Executor<D, E> {
    /// Without a token the job can't succeed until the user connects Discogs; the next sync lists the release
    /// again, which queues a new fetch.
    async fn discogs_token(&self) -> Result<DiscogsToken, JobError> {
        match self.app.discogs_token().await {
            Ok(Some(token)) => Ok(token),
            Ok(None) => Err(JobError::permanent(DiscogsError::Unauthorized)),
            Err(error) => Err(JobError::retry(STORE_RETRY, error)),
        }
    }

    async fn sync(&self, full: bool, job: &ClaimedJob) -> Result<(), JobError> {
        let token = self.discogs_token().await?;
        let username = self
            .app
            .read(read_settings)
            .await?
            .discogs_username
            .ok_or_else(|| JobError::permanent(DiscogsError::Unauthorized))?;
        let run = SyncRun {
            token: &token,
            username: &username,
            full,
            origin: job.origin,
        };
        self.app.sync_discogs_lists(&*self.discogs, run).await
    }
}

impl<D: Discogs, E: EngineJobs> JobExecutor for Executor<D, E> {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        match &job.payload {
            JobPayload::FetchRelease { release, discogs } => {
                let token = self.discogs_token().await?;
                let fetched = self.discogs.release(&token, *discogs).await?;
                self.app
                    .handle(
                        *release,
                        Input::ReleaseFetched(Box::new(fetched)),
                        job.origin,
                    )
                    .await?;
                Ok(())
            }
            JobPayload::DiscogsSync { full } => self.sync(*full, &job).await,
            JobPayload::ReleaseSearch { .. }
            | JobPayload::TrackSearch { .. }
            | JobPayload::CancelTransfers { .. } => self.engine.run(job).await,
        }
    }
}

impl From<HandleError> for JobError {
    fn from(error: HandleError) -> Self {
        match error {
            HandleError::Store(_) => Self::retry(STORE_RETRY, error),
            HandleError::Rejected(_) | HandleError::UnknownRelease(_) => Self::permanent(error),
        }
    }
}

impl From<StoreError> for JobError {
    fn from(error: StoreError) -> Self {
        Self::retry(STORE_RETRY, error)
    }
}
