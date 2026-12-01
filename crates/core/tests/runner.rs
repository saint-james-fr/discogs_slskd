//! The job runner: concurrency across a release's jobs, crash recovery, panics, waking without polling.
#![cfg(test)]

use std::sync::Arc;
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use domain::{Input, JobPayload, ReleaseBuilder, ReleaseId, Timestamp, TransferId};
use dss_core::App;
use dss_core::clock::{Clock, ManualClock};
use dss_core::engine::EngineState;
use dss_core::jobs::{Claim, ClaimedJob, JobError, JobExecutor, Origin, RunnerConfig};
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{enqueue, save_release, with_connection};
use dss_testkit::MemorySecrets;
use tokio::sync::{Barrier, mpsc};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

/// A deadlock guard, not a wait: every test finishes in milliseconds when correct.
const GUARD: Duration = Duration::from_secs(10);

const LEASE: Duration = Duration::from_mins(1);

/// With slskd ready, so search and transfer jobs may start.
fn app() -> (App, Arc<ManualClock>) {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(1_000_000)));
    let app = App::new(
        writer,
        Arc::clone(&clock) as Arc<dyn Clock>,
        Arc::new(MemorySecrets::default()),
    );
    app.set_engine_state(EngineState::Ready);
    (app, clock)
}

fn config() -> RunnerConfig {
    RunnerConfig {
        lease: LEASE,
        shutdown_grace: Duration::ZERO,
    }
}

fn search(release: i64) -> JobPayload {
    JobPayload::ReleaseSearch {
        release: ReleaseId(release),
    }
}

fn cancel(release: i64) -> JobPayload {
    JobPayload::CancelTransfers {
        release: ReleaseId(release),
        transfers: vec![TransferId::from("t")],
    }
}

async fn add(app: &App, payload: JobPayload) {
    add_at(app, payload, Timestamp(0)).await;
}

async fn add_at(app: &App, payload: JobPayload, run_after: Timestamp) {
    with_connection(app, move |conn| {
        enqueue(conn, &payload, Origin::User, run_after)
    })
    .await
    .unwrap();
}

async fn job_states(app: &App) -> Vec<(String, i64, Option<String>)> {
    with_connection(app, |conn| {
        let mut statement =
            conn.prepare("SELECT state, attempts, last_error FROM jobs ORDER BY id")?;
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))?
            .collect::<Result<Vec<_>, _>>()
    })
    .await
    .unwrap()
}

/// Each job waits at the barrier, so none finishes unless all of them run at the same time.
#[derive(Debug)]
struct Rendezvous {
    barrier: Barrier,
    passed: mpsc::UnboundedSender<JobPayload>,
}

impl JobExecutor for Rendezvous {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        self.barrier.wait().await;
        self.passed.send(job.payload).unwrap();
        Ok(())
    }
}

#[tokio::test]
async fn a_releases_search_runs_while_its_transfer_job_runs() {
    let (app, _clock) = app();
    add(&app, search(1)).await;
    add(&app, cancel(1)).await;
    let (passed, mut through) = mpsc::unbounded_channel();
    let runner = app.runner(
        Arc::new(Rendezvous {
            barrier: Barrier::new(2),
            passed,
        }),
        config(),
    );
    let cancel_token = CancellationToken::new();
    let loop_task = {
        let cancel_token = cancel_token.clone();
        tokio::spawn(async move { runner.run(cancel_token).await })
    };

    for _ in 0..2 {
        timeout(GUARD, through.recv())
            .await
            .expect("both jobs must run at once to pass the barrier");
    }
    cancel_token.cancel();
    timeout(GUARD, loop_task).await.unwrap().unwrap().unwrap();
}

/// Reports each job it runs.
#[derive(Debug)]
struct Reports {
    ran: mpsc::UnboundedSender<JobPayload>,
}

impl JobExecutor for Reports {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        self.ran.send(job.payload).unwrap();
        Ok(())
    }
}

#[tokio::test]
async fn a_search_waiting_for_the_engine_starts_when_it_is_ready() {
    let (app, _clock) = app();
    app.set_engine_state(EngineState::NotSignedIn {
        state: "Disconnected".to_owned(),
    });
    add(&app, search(1)).await;
    let (ran, mut reports) = mpsc::unbounded_channel();
    let runner = app.runner(Arc::new(Reports { ran }), config());
    let cancel_token = CancellationToken::new();
    let loop_task = {
        let cancel_token = cancel_token.clone();
        tokio::spawn(async move { runner.run(cancel_token).await })
    };

    tokio::task::yield_now().await;
    assert!(reports.try_recv().is_err(), "slskd isn't ready");
    app.set_engine_state(EngineState::Ready);

    assert_eq!(
        timeout(GUARD, reports.recv()).await.unwrap(),
        Some(search(1)),
        "the runner wakes on the engine, without polling"
    );
    cancel_token.cancel();
    timeout(GUARD, loop_task).await.unwrap().unwrap().unwrap();
}

#[derive(Debug, Default)]
struct Counting {
    runs: AtomicU32,
}

impl JobExecutor for Counting {
    async fn execute(&self, _job: ClaimedJob) -> Result<(), JobError> {
        self.runs.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }
}

#[tokio::test]
async fn a_job_abandoned_mid_run_runs_again_once_its_lease_expires() {
    let (app, clock) = app();
    add(&app, search(1)).await;
    let executor = Arc::new(Counting::default());
    let runner = app.runner(Arc::clone(&executor), config());

    let Claim::Job(first) = runner.claim().await.unwrap() else {
        panic!("job should be claimable");
    };
    assert_eq!(first.attempt, 1);
    // The app dies here: the job is never finished.
    assert_eq!(runner.run_until_idle().await.unwrap(), []);

    clock.advance(LEASE);
    let ran = runner.run_until_idle().await.unwrap();

    assert_eq!(ran, [first.id]);
    assert_eq!(executor.runs.load(Ordering::SeqCst), 1);
    assert_eq!(job_states(&app).await, []);
}

#[derive(Debug)]
struct PanicsOnSearch;

impl JobExecutor for PanicsOnSearch {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        match job.payload {
            JobPayload::ReleaseSearch { .. } | JobPayload::TrackSearch { .. } => {
                panic!("parser bug")
            }
            JobPayload::FetchRelease { .. }
            | JobPayload::CancelTransfers { .. }
            | JobPayload::RequestTransfers { .. }
            | JobPayload::CoverArt { .. }
            | JobPayload::FileTrack { .. }
            | JobPayload::DiscogsSync { .. } => Ok(()),
        }
    }
}

#[tokio::test]
async fn a_panicking_job_fails_alone() {
    let (app, _clock) = app();
    add(&app, search(1)).await;
    add(&app, cancel(2)).await;
    let runner = app.runner(Arc::new(PanicsOnSearch), config());

    let ran = runner.run_until_idle().await.unwrap();

    assert_eq!(ran.len(), 2);
    let states = job_states(&app).await;
    assert_eq!(states.len(), 1);
    assert_eq!(states[0].0, "failed");
    assert!(states[0].2.as_deref().unwrap().contains("panicked"));
}

#[derive(Debug)]
struct PanicsOnSearchReportsCancel {
    finished: mpsc::UnboundedSender<JobPayload>,
}

impl JobExecutor for PanicsOnSearchReportsCancel {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        match job.payload {
            JobPayload::ReleaseSearch { .. } | JobPayload::TrackSearch { .. } => {
                panic!("parser bug")
            }
            payload @ (JobPayload::FetchRelease { .. }
            | JobPayload::CancelTransfers { .. }
            | JobPayload::RequestTransfers { .. }
            | JobPayload::CoverArt { .. }
            | JobPayload::FileTrack { .. }
            | JobPayload::DiscogsSync { .. }) => {
                self.finished.send(payload).unwrap();
                Ok(())
            }
        }
    }
}

#[tokio::test]
async fn the_running_loop_survives_a_panicking_job() {
    let (app, _clock) = app();
    add(&app, search(1)).await;
    add(&app, cancel(2)).await;
    let (finished, mut done) = mpsc::unbounded_channel();
    let drain_on_shutdown = RunnerConfig {
        shutdown_grace: Duration::from_secs(5),
        ..config()
    };
    let runner = app.runner(
        Arc::new(PanicsOnSearchReportsCancel { finished }),
        drain_on_shutdown,
    );
    let cancel_token = CancellationToken::new();
    let loop_task = {
        let cancel_token = cancel_token.clone();
        tokio::spawn(async move { runner.run(cancel_token).await })
    };

    assert_eq!(timeout(GUARD, done.recv()).await.unwrap(), Some(cancel(2)));
    cancel_token.cancel();
    timeout(GUARD, loop_task).await.unwrap().unwrap().unwrap();

    let states = job_states(&app).await;
    assert_eq!(states.len(), 1);
    assert_eq!(states[0].0, "failed");
}

/// Reports that it started, then never finishes.
#[derive(Debug)]
struct Hangs {
    started: mpsc::UnboundedSender<JobPayload>,
}

impl JobExecutor for Hangs {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        self.started.send(job.payload).unwrap();
        std::future::pending().await
    }
}

#[tokio::test]
async fn a_job_stopped_at_shutdown_goes_back_to_the_queue_with_its_attempt() {
    let (app, _clock) = app();
    add(&app, search(1)).await;
    let (started, mut runs) = mpsc::unbounded_channel();
    let runner = app.runner(Arc::new(Hangs { started }), config());
    let cancel_token = CancellationToken::new();
    let loop_task = {
        let cancel_token = cancel_token.clone();
        tokio::spawn(async move { runner.run(cancel_token).await })
    };

    assert_eq!(timeout(GUARD, runs.recv()).await.unwrap(), Some(search(1)));
    cancel_token.cancel();
    timeout(GUARD, loop_task).await.unwrap().unwrap().unwrap();

    assert_eq!(job_states(&app).await, [("queued".into(), 0, None)]);
}

#[derive(Debug)]
struct Reporting {
    started: mpsc::UnboundedSender<JobPayload>,
}

impl JobExecutor for Reporting {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        self.started.send(job.payload).unwrap();
        Ok(())
    }
}

#[tokio::test]
async fn the_running_loop_wakes_on_new_work_and_on_due_time() {
    let (app, clock) = app();
    let later = clock.now().plus(Duration::from_secs(30));
    add_at(&app, cancel(7), later).await;
    let (started, mut runs) = mpsc::unbounded_channel();
    let finish_on_shutdown = RunnerConfig {
        shutdown_grace: Duration::from_secs(5),
        ..config()
    };
    let runner = app.runner(Arc::new(Reporting { started }), finish_on_shutdown);
    let cancel_token = CancellationToken::new();
    let loop_task = {
        let cancel_token = cancel_token.clone();
        tokio::spawn(async move { runner.run(cancel_token).await })
    };

    let id = ReleaseId(1);
    let release = ReleaseBuilder::new(id).tracks(&["A1"]).build().unwrap();
    with_connection(&app, move |conn| save_release(conn, None, &release))
        .await
        .unwrap();
    app.handle(id, Input::HuntRelease, Origin::User)
        .await
        .unwrap();
    assert_eq!(
        timeout(GUARD, runs.recv()).await.unwrap(),
        Some(search(id.0)),
        "woken by the enqueue"
    );

    clock.advance(Duration::from_secs(30));
    assert_eq!(
        timeout(GUARD, runs.recv()).await.unwrap(),
        Some(cancel(7)),
        "woken by the due time"
    );

    cancel_token.cancel();
    timeout(GUARD, loop_task).await.unwrap().unwrap().unwrap();
    assert_eq!(job_states(&app).await, []);
}
