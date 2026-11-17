use std::sync::Arc;
use std::time::Duration;

use domain::{History, Input, JobPayload, Position, ReleaseId, SyncedRelease, Timestamp};
use dss_core::clock::{Clock, ManualClock};
use dss_core::jobs::{ClaimedJob, JobError, JobExecutor, Origin, Runner, RunnerConfig};
use dss_core::release::{
    HandleError, ReleaseDetail, ReleaseSummary, get_release, history, list_summaries,
};
use dss_core::store::{StoreError, Writer, open_in_memory};
use dss_core::{App, Notice};
use rusqlite::Connection;
use tokio::runtime::Runtime;
use tokio::sync::{broadcast, mpsc};

use crate::timeline::Timeline;

/// 2026-01-01T00:00:00Z: scenarios start at a fixed instant so timelines are reproducible.
const START: Timestamp = Timestamp(1_767_225_600_000);

/// Stands in for the slskd, Discogs and filesystem ports until they exist (M1–M3): jobs that would use them
/// are recorded and succeed.
#[derive(Debug)]
pub struct PendingPorts {
    ran: mpsc::UnboundedSender<JobPayload>,
}

impl PendingPorts {
    /// The executor, and the payloads of the jobs it ran.
    pub fn new() -> (Self, mpsc::UnboundedReceiver<JobPayload>) {
        let (ran, payloads) = mpsc::unbounded_channel();
        (Self { ran }, payloads)
    }
}

impl JobExecutor for PendingPorts {
    async fn execute(&self, job: ClaimedJob) -> Result<(), JobError> {
        // The receiver lives in the World that owns this executor.
        drop(self.ran.send(job.payload));
        Ok(())
    }
}

/// One app instance with fakes, driven step by step. Assert on what the user sees: `view`, `list`,
/// `notices`, `history`.
#[derive(Debug)]
pub struct World {
    runtime: Runtime,
    app: App,
    clock: Arc<ManualClock>,
    runner: Runner<PendingPorts>,
    ran: mpsc::UnboundedReceiver<JobPayload>,
    notices: broadcast::Receiver<Notice>,
    seen: Vec<Notice>,
    timeline: Timeline,
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

impl World {
    pub fn new() -> Self {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("tokio runtime");
        let (writer, _thread) =
            Writer::spawn(open_in_memory().expect("in-memory store")).expect("writer thread");
        let clock = Arc::new(ManualClock::new(START));
        let app = App::new(writer, Arc::clone(&clock) as Arc<dyn Clock>);
        let (executor, ran) = PendingPorts::new();
        let runner = app.runner(Arc::new(executor), RunnerConfig::default());
        let notices = app.subscribe();
        Self {
            runtime,
            app,
            clock,
            runner,
            ran,
            notices,
            seen: Vec::new(),
            timeline: Timeline::new(START),
        }
    }

    pub fn app(&self) -> &App {
        &self.app
    }

    /// What a Discogs collection sync does for one release.
    pub fn sync(&mut self, synced: SyncedRelease) -> ReleaseId {
        let name = format!("{} - {}", synced.artist, synced.title);
        let before = self.history_rows();
        let id = self
            .runtime
            .block_on(self.app.sync_release(synced, Origin::Auto))
            .expect("sync_release");
        self.timeline.record(
            self.clock.now(),
            "discogs",
            format!("synced {name:?} as release {}", id.0),
        );
        let committed = self.history_rows() > before;
        self.check_notices(id, committed);
        id
    }

    pub fn user(&mut self) -> User<'_> {
        User { world: self }
    }

    /// Sends one input through `handle` and checks that it announced exactly what it committed.
    pub fn handle(
        &mut self,
        release: ReleaseId,
        input: Input,
        origin: Origin,
    ) -> Result<(), HandleError> {
        let label = format!("{input:?} on release {}", release.0);
        let before = self.history_rows();
        let result = self
            .runtime
            .block_on(self.app.handle(release, input, origin));
        let outcome = match &result {
            Ok(()) => "ok".to_owned(),
            Err(error) => format!("refused: {error}"),
        };
        self.timeline.record(
            self.clock.now(),
            actor(origin),
            format!("{label} → {outcome}"),
        );
        let committed = self.history_rows() > before;
        self.check_notices(release, committed);
        result
    }

    /// Runs due jobs one at a time until none may run. Returns what ran.
    pub fn run_until_idle(&mut self) -> Vec<JobPayload> {
        self.runtime
            .block_on(self.runner.run_until_idle())
            .expect("job runner");
        let mut ran = Vec::new();
        while let Ok(payload) = self.ran.try_recv() {
            self.timeline
                .record(self.clock.now(), "job", format!("ran {payload:?}"));
            ran.push(payload);
        }
        ran
    }

    pub fn advance(&mut self, by: Duration) {
        self.clock.advance(by);
        self.timeline
            .record(self.clock.now(), "clock", format!("advanced {by:?}"));
    }

    pub fn view(&self, release: ReleaseId) -> ReleaseDetail {
        self.read(move |conn| get_release(conn, release))
            .expect("the viewed release exists")
    }

    pub fn list(&self) -> Vec<ReleaseSummary> {
        self.read(list_summaries)
    }

    pub fn history(&self, release: ReleaseId) -> Vec<History> {
        self.read(move |conn| history(conn, release))
            .into_iter()
            .map(|entry| entry.entry)
            .collect()
    }

    /// Every notice sent so far, in order.
    pub fn notices(&self) -> &[Notice] {
        &self.seen
    }

    fn read<T: Send + 'static>(
        &self,
        query: impl FnOnce(&Connection) -> Result<T, StoreError> + Send + 'static,
    ) -> T {
        self.runtime
            .block_on(self.app.read(query))
            .expect("store query")
    }

    /// Every committed change appends history, so a growing count is how the harness knows one happened.
    fn history_rows(&self) -> i64 {
        self.read(|conn| {
            Ok(conn.query_row("SELECT count(*) FROM release_history", [], |row| row.get(0))?)
        })
    }

    fn check_notices(&mut self, release: ReleaseId, committed: bool) {
        let mut sent = Vec::new();
        while let Ok(notice) = self.notices.try_recv() {
            self.timeline
                .record(self.clock.now(), "notice", format!("{notice:?}"));
            sent.push(notice);
        }
        let expected = if committed {
            vec![Notice::ReleaseChanged(release)]
        } else {
            Vec::new()
        };
        assert_eq!(
            sent,
            expected,
            "every committed change announces itself exactly once, and nothing else does\n{}",
            self.timeline.render()
        );
        self.seen.extend(sent);
    }
}

impl Drop for World {
    fn drop(&mut self) {
        #[expect(
            clippy::print_stderr,
            reason = "the timeline is the scenario's debug output"
        )]
        {
            eprintln!("{}", self.timeline.render());
        }
    }
}

/// Commands as the UI sends them (`Origin::User`).
#[derive(Debug)]
pub struct User<'w> {
    world: &'w mut World,
}

impl User<'_> {
    pub fn hunt(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world.handle(release, Input::HuntRelease, Origin::User)
    }

    pub fn untick(self, release: ReleaseId, position: &str) -> Result<(), HandleError> {
        self.set_wanted(release, position, false)
    }

    pub fn tick(self, release: ReleaseId, position: &str) -> Result<(), HandleError> {
        self.set_wanted(release, position, true)
    }

    fn set_wanted(
        self,
        release: ReleaseId,
        position: &str,
        wanted: bool,
    ) -> Result<(), HandleError> {
        self.world.handle(
            release,
            Input::SetTrackWanted {
                position: Position::from(position),
                wanted,
            },
            Origin::User,
        )
    }
}

const fn actor(origin: Origin) -> &'static str {
    match origin {
        Origin::User => "user",
        Origin::Auto => "auto",
        Origin::Background => "bg",
    }
}
