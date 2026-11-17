use std::collections::HashMap;
use std::sync::{Mutex, PoisonError};

use domain::{DiscogsId, FetchedRelease, JobPayload};
use dss_core::EngineJobs;
use dss_core::collection::{Discogs, DiscogsError};
use dss_core::jobs::{ClaimedJob, JobError, JobExecutor};
use tokio::sync::mpsc;

use crate::fixtures::DiscogsRelease;

/// Discogs as a map of releases. Tests add what Discogs would answer.
#[derive(Debug, Default)]
pub struct FakeDiscogs {
    releases: Mutex<HashMap<DiscogsId, FetchedRelease>>,
}

impl FakeDiscogs {
    pub fn add(&self, release: &DiscogsRelease) {
        self.releases
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(release.fetched.discogs, release.fetched.clone());
    }
}

impl Discogs for FakeDiscogs {
    async fn release(&self, id: DiscogsId) -> Result<FetchedRelease, DiscogsError> {
        self.releases
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&id)
            .cloned()
            .ok_or_else(|| DiscogsError::NotFound(format!("release {}", id.0)))
    }
}

/// slskd jobs succeed without doing anything until the slskd port and `FakeSlskd` arrive (M2).
#[derive(Debug, Default)]
pub struct RecordedEngine;

impl EngineJobs for RecordedEngine {
    async fn run(&self, _job: ClaimedJob) -> Result<(), JobError> {
        Ok(())
    }
}

/// Wraps an executor and reports the payload of every job it runs.
#[derive(Debug)]
pub struct Recorded<E> {
    inner: E,
    ran: mpsc::UnboundedSender<JobPayload>,
}

impl<E> Recorded<E> {
    /// The executor, and the payloads of the jobs it ran.
    pub fn new(inner: E) -> (Self, mpsc::UnboundedReceiver<JobPayload>) {
        let (ran, payloads) = mpsc::unbounded_channel();
        (Self { inner, ran }, payloads)
    }
}

impl<E: JobExecutor> JobExecutor for Recorded<E> {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        // A closed receiver means nobody is reading the record any more; the job still runs.
        drop(self.ran.send(job.payload.clone()));
        self.inner.execute(job).await
    }
}
