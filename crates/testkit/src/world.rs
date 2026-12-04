use std::collections::{BTreeMap, BTreeSet};
use std::future::Future;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use domain::{History, Input, JobPayload, ReleaseId, Timestamp};
use dss_core::auto_hunt::{AutoFacts, AutoPass};
use dss_core::clock::{Clock, ManualClock};
use dss_core::engine::{EnginePlan, EngineState, Host};
use dss_core::jobs::{Origin, Runner, RunnerConfig};
use dss_core::release::{
    HandleError, ReleaseDetail, ReleaseSummary, get_release, history, list_summaries, needs_you,
    needs_you_counts, repair::Repaired,
};
use dss_core::release::{NeedsYouCounts, NeedsYouEntry};
use dss_core::secrets::{SecretKey, SecretStore};
use dss_core::settings::{Folders, SettingsError, SettingsView};
use dss_core::store::{StoreError, Writer, open_in_memory};
use dss_core::transfer::tick as transfer_monitor_tick;
use dss_core::volumes::{FakeVolumes, SharedVolumes};

mod manual;
use dss_core::{App, Executor, Notice};
use rusqlite::Connection;
use rusqlite::OptionalExtension as _;
use tokio::runtime::Runtime;
use tokio::sync::{broadcast, mpsc};

use crate::fakes::{
    DISCOGS_TOKEN, FakeDiscogs, MemorySecrets, Recorded, SOULSEEK_PASSWORD, SOULSEEK_USER,
};
use crate::fixtures::DiscogsRelease;
use crate::library::{FakeLibraryFs, shared_library_fs};
use crate::slskd::FakeSlskd;
use crate::tagger::{FakeTagger, shared_tagger};
use crate::timeline::Timeline;
use tempfile::TempDir;

type WorldExecutor = Recorded<Executor<FakeDiscogs, FakeSlskd>>;

/// 2026-01-01T00:00:00Z: scenarios start at a fixed instant so timelines are reproducible.
const START: Timestamp = Timestamp(1_767_225_600_000);

/// One app instance with fakes, driven step by step. Assert on what the user sees: `view`, `list`,
/// `notices`, `history`.
#[derive(Debug)]
pub struct World {
    pub(crate) runtime: Runtime,
    pub(crate) app: App,
    pub(crate) clock: Arc<ManualClock>,
    pub(crate) discogs: Arc<FakeDiscogs>,
    pub(crate) slskd: Arc<FakeSlskd>,
    pub(crate) volumes: Arc<FakeVolumes>,
    pub(crate) library: Arc<FakeLibraryFs>,
    pub(crate) secrets: Arc<MemorySecrets>,
    pub(crate) runner: Runner<WorldExecutor>,
    pub(crate) ran: mpsc::UnboundedReceiver<JobPayload>,
    pub(crate) notices: broadcast::Receiver<Notice>,
    pub(crate) seen: Vec<Notice>,
    pub(crate) timeline: Timeline,
    pub(crate) folder_roots: TempDir,
    /// The lookup currently on the page: what a download names (P6).
    pub(crate) last_search: Option<u32>,
}

impl Default for World {
    fn default() -> Self {
        Self::new()
    }
}

impl World {
    /// An install that finished onboarding: Discogs connected, folders saved, the Soulseek account
    /// `SOULSEEK_USER` set.
    pub fn new() -> Self {
        let mut world = Self::before_soulseek();
        world
            .user()
            .save_soulseek_account(SOULSEEK_USER, SOULSEEK_PASSWORD, false)
            .expect("save the Soulseek account");
        world.user().finish_onboarding().expect("finish onboarding");
        world.run_until_idle();
        world.forget_setup_notices();
        world
    }

    /// Onboarding up to the Soulseek step: Discogs connected, folders saved.
    pub fn before_soulseek() -> Self {
        let mut world = Self::fresh_install();
        world
            .user()
            .connect_discogs(DISCOGS_TOKEN)
            .expect("connect Discogs");
        let folders = world.listable_folders();
        world.user().save_folders(folders).expect("save folders");
        world.forget_setup_notices();
        world
    }

    /// Onboarding writes settings, and each write announces itself. A journey test starts from no notices: what it
    /// asserts is what its own steps caused.
    fn forget_setup_notices(&mut self) {
        self.drain_notices();
        self.seen.clear();
    }

    pub fn library_root(&self) -> PathBuf {
        self.folder_roots.path().join("library")
    }

    /// Real directories on disk so volume reachability and transfer jobs match production.
    pub fn folders(&self) -> Folders {
        self.listable_folders()
    }

    fn listable_folders(&self) -> Folders {
        let downloads = self.folder_roots.path().join("downloads");
        let incomplete = self.folder_roots.path().join("incomplete");
        let library = self.folder_roots.path().join("library");
        std::fs::create_dir_all(&downloads).expect("downloads folder");
        std::fs::create_dir_all(&incomplete).expect("incomplete folder");
        std::fs::create_dir_all(&library).expect("library folder");
        Folders {
            downloads,
            incomplete,
            library,
        }
    }

    /// First launch: nothing set, nothing in the keychain. slskd is up and logged in, with nobody sharing.
    pub fn fresh_install() -> Self {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .build()
            .expect("tokio runtime");
        let (writer, _thread) =
            Writer::spawn(open_in_memory().expect("in-memory store")).expect("writer thread");
        let clock = Arc::new(ManualClock::new(START));
        let secrets = Arc::new(MemorySecrets::default());
        let app = App::new(
            writer,
            Arc::clone(&clock) as Arc<dyn Clock>,
            Arc::clone(&secrets) as Arc<dyn SecretStore>,
        )
        // Scenarios start at 2026-01-01T00:00:00Z and must not depend on the machine's time zone: the window
        // (S11) reads UTC unless a scenario sets another calendar.
        .with_zone(Arc::new(domain::schedule::UtcZone));
        app.set_engine_state(EngineState::Ready);
        let discogs = Arc::new(FakeDiscogs::default());
        let slskd = Arc::new(FakeSlskd::default());
        let volumes = Arc::new(FakeVolumes::new());
        let library = Arc::new(FakeLibraryFs::new());
        let tagger = Arc::new(FakeTagger::new());
        let executor_volumes: SharedVolumes = Arc::clone(&volumes) as SharedVolumes;
        let (executor_library, executor_space) = shared_library_fs(Arc::clone(&library));
        let (executor, ran) = Recorded::new(Executor::with_jobs_ports(
            app.clone(),
            Arc::clone(&discogs),
            Arc::clone(&slskd),
            executor_volumes,
            executor_library,
            executor_space,
            shared_tagger(tagger),
        ));
        let runner = app.runner(Arc::new(executor), RunnerConfig::default());
        let notices = app.subscribe();
        let folder_roots = TempDir::new().expect("scenario folder roots");
        slskd.write_downloads_into(Arc::clone(&library), folder_roots.path().join("downloads"));
        Self {
            runtime,
            app,
            clock,
            discogs,
            slskd,
            volumes,
            library,
            secrets,
            runner,
            ran,
            notices,
            seen: Vec::new(),
            timeline: Timeline::new(START),
            folder_roots,
            last_search: None,
        }
    }

    pub fn app(&self) -> &App {
        &self.app
    }

    pub fn discogs(&self) -> &FakeDiscogs {
        &self.discogs
    }

    /// The fake slskd itself, to hand to something that outlives a borrow (the peer control router).
    pub fn shared_slskd(&self) -> Arc<FakeSlskd> {
        Arc::clone(&self.slskd)
    }

    pub fn slskd(&self) -> &FakeSlskd {
        &self.slskd
    }

    /// Paths written under the configured library root (on-disk filing in scenarios).
    pub fn library_files(&self) -> Vec<PathBuf> {
        self.library.paths_under(self.folders().library.as_path())
    }

    pub fn set_disk_free_bytes(&self, free_bytes: u64) {
        let folders = self.folders();
        self.library
            .set_volume_space(folders.downloads.as_path(), free_bytes);
        self.library
            .set_volume_space(folders.library.as_path(), free_bytes);
    }

    pub fn set_volumes_readable(&self, readable: bool) {
        self.volumes.set_readable(readable);
    }

    /// Whoever watches slskd says it can't take searches (down, or logged out of Soulseek).
    pub fn engine_down(&mut self) {
        self.app.set_engine_state(EngineState::NotSignedIn {
            state: "Disconnected".to_owned(),
        });
        self.timeline
            .record(self.clock.now(), "engine", "not ready");
        self.expect_engine_notice();
    }

    pub fn engine_up(&mut self) {
        self.app.set_engine_state(EngineState::Ready);
        self.timeline.record(self.clock.now(), "engine", "ready");
        self.expect_engine_notice();
    }

    fn expect_engine_notice(&mut self) {
        let sent = self.drain_notices();
        assert_eq!(
            sent,
            [Notice::EngineChanged],
            "an engine change announces itself once\n{}",
            self.timeline.render()
        );
    }

    /// Where `engine_plan` puts the bundled slskd.
    pub fn host() -> Host {
        Host {
            spawn: true,
            binary: PathBuf::from("/app/slskd/slskd"),
            app_dir: PathBuf::from("/data/slskd"),
            parent: 4242,
        }
    }

    /// What the engine supervisor would run now.
    pub fn engine_plan(&self) -> EnginePlan {
        self.runtime
            .block_on(self.app.engine_plan(&World::host()))
            .expect("engine plan")
    }

    /// The fake keychain's entry.
    pub fn secret(&self, key: SecretKey) -> Option<String> {
        self.secrets.get(key).expect("memory keychain")
    }

    /// Every value in the settings table, to check what never lands there.
    pub fn stored_settings(&self) -> Vec<String> {
        self.read(|conn| {
            let mut statement = conn.prepare("SELECT value FROM settings")?;
            let values = statement
                .query_map([], |row| row.get(0))?
                .collect::<Result<_, _>>()?;
            Ok(values)
        })
    }

    /// What a Discogs sync does for one release: Discogs knows it, a page lists it, and the queue drains (which
    /// fetches its tracklist the first time).
    pub fn sync(&mut self, release: &DiscogsRelease) -> ReleaseId {
        self.discogs.add(release);
        let listed = &release.listed;
        let name = format!("{} - {}", listed.catalog.artist, listed.catalog.title);
        let before = self.history_rows();
        let id = self
            .runtime
            .block_on(self.app.list_release(listed.clone(), Origin::Background))
            .expect("list_release");
        self.timeline.record(
            self.clock.now(),
            "discogs",
            format!("listed {name:?} as release {}", id.0),
        );
        let committed = self.history_rows() > before;
        self.check_notices(id, committed, false);
        self.run_until_idle();
        id
    }

    pub fn user(&mut self) -> User<'_> {
        User::new(self)
    }

    /// Sends one input through `handle` and checks that it announced exactly what it committed.
    pub fn handle(
        &mut self,
        release: ReleaseId,
        input: Input,
        origin: Origin,
    ) -> Result<(), HandleError> {
        let label = format!("{input:?} on release {}", release.0);
        let library_disk = match &input {
            Input::LocalFileFiled { .. }
            | Input::TrackFiled { .. }
            | Input::TrackRepathed { .. }
            | Input::ClearStaleFile { .. } => true,
            Input::RemoveTrack { position } => self
                .view(release)
                .tracks
                .iter()
                .any(|track| &track.position == position && track.outcome.is_filed()),
            Input::ReleaseListed(_)
            | Input::ReleaseFetched(_)
            | Input::TracklistReplaced(_)
            | Input::SetTrackWanted { .. }
            | Input::HuntRelease
            | Input::SkipRelease
            | Input::UnskipRelease
            | Input::StopHunt
            | Input::SearchFinished(_)
            | Input::SearchTrackNow { .. }
            | Input::ManualRelease(_)
            | Input::DiscogsMetadata(_)
            | Input::PickedFolder(_)
            | Input::RetriesExhausted { .. }
            | Input::DownloadBest
            | Input::DownloadBestAnyway
            | Input::CancelTransfers
            | Input::CancelTransfer { .. }
            | Input::DownloadTracks { .. }
            | Input::DownloadPicks { .. }
            | Input::TransferObserved { .. } => false,
        };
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
        self.check_notices(release, committed, library_disk);
        result
    }

    /// Runs due jobs one at a time until none may run. Returns what ran. Jobs report through `handle`, so every
    /// release that changed must have been announced, and no other.
    pub fn run_until_idle(&mut self) -> Vec<JobPayload> {
        let before_hist = self.history_by_release();
        let before_rollup = self.release_rollups();
        loop {
            let ran = self
                .runtime
                .block_on(self.runner.run_until_idle())
                .expect("job runner");
            if ran.is_empty()
                && self
                    .runtime
                    .block_on(transfer_monitor_tick(
                        &self.app,
                        &self.slskd,
                        Origin::Background,
                    ))
                    .expect("transfer monitor")
                    == 0
            {
                break;
            }
        }
        let after_hist = self.history_by_release();
        let after_rollup = self.release_rollups();
        let mut committed: BTreeSet<ReleaseId> = after_hist
            .iter()
            .filter(|(release, rows)| before_hist.get(*release) != Some(*rows))
            .map(|(release, _)| *release)
            .collect();
        committed.extend(
            after_rollup
                .iter()
                .filter(|(release, rollup)| before_rollup.get(*release) != Some(*rollup))
                .map(|(release, _)| *release),
        );
        let announced: BTreeSet<ReleaseId> = self
            .drain_notices()
            .into_iter()
            .filter_map(|notice| match notice {
                Notice::ReleaseChanged { release, .. } => Some(release),
                Notice::JobsChanged(_)
                | Notice::EngineChanged
                | Notice::RankingChanged
                | Notice::SettingsChanged => None,
            })
            .collect();
        assert_eq!(
            announced,
            committed,
            "jobs announce the releases they changed, and only those\n{}",
            self.timeline.render()
        );
        let mut ran = Vec::new();
        while let Ok(payload) = self.ran.try_recv() {
            self.timeline
                .record(self.clock.now(), "job", format!("ran {payload:?}"));
            ran.push(payload);
        }
        ran
    }

    /// Runs due jobs but not the transfer monitor, for a test that must act while a transfer is still in flight.
    ///
    /// Notices are drained but not compared: a transfer moving between active states (queued → in progress) is a
    /// committed change that alters neither history nor the rollup, so the strict announce-once check in
    /// `run_until_idle` would report it as unexpected. That check still runs whenever the test later calls
    /// `run_until_idle`.
    pub fn run_jobs_only(&mut self) -> Vec<JobPayload> {
        loop {
            let ran = self
                .runtime
                .block_on(self.runner.run_until_idle())
                .expect("job runner");
            if ran.is_empty() {
                break;
            }
        }
        drop(self.drain_notices());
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

    /// Moves the clock to an instant (never backwards), for asserting on a wait found in the view.
    pub fn set_now(&mut self, at: Timestamp) {
        let now = self.clock.now();
        if at > now {
            self.advance(Duration::from_millis(
                u64::try_from(at.0 - now.0).unwrap_or_default(),
            ));
        }
    }

    /// The app starting again: the launch sync is queued and the queue drains. Returns what ran.
    pub fn launch(&mut self) -> Vec<JobPayload> {
        self.runtime.block_on(self.app.on_launch()).expect("launch");
        self.timeline.record(self.clock.now(), "app", "launched");
        self.run_until_idle()
    }

    /// The scenario clock's current instant.
    /// Runs one async call against this world's app on its own runtime. User actions are sync; file work is async.
    pub fn block_on<F: Future>(&self, future: F) -> F::Output {
        self.runtime.block_on(future)
    }

    pub fn now(&self) -> Timestamp {
        self.clock.now()
    }

    /// How many *search* jobs are in this state, which is what the Diagnostics counters summarise.
    pub fn search_jobs(&self, state: &str) -> u32 {
        let state = state.to_owned();
        self.read(move |conn| {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM jobs WHERE state = ?1 AND slot_group = 'search'",
                [state],
                |row| row.get(0),
            )?;
            Ok(u32::try_from(count).unwrap_or(u32::MAX))
        })
    }

    /// The live Diagnostics counters, as the page reads them.
    pub fn activity(&self) -> dss_core::diagnostics::Activity {
        let now = self.clock.now();
        self.read(move |conn| dss_core::diagnostics::activity(conn, now))
    }

    /// The searches running right now, as the page names them.
    pub fn search_slots(&self) -> Vec<dss_core::diagnostics::SearchSlot> {
        self.read(dss_core::diagnostics::search_slots)
    }

    /// What happened, newest first, under the page's filters.
    pub fn entries(
        &self,
        areas: &[dss_core::diagnostics::Area],
        min_level: Option<dss_core::diagnostics::Level>,
    ) -> Vec<dss_core::diagnostics::Entry> {
        let areas = areas.to_vec();
        self.read(move |conn| dss_core::diagnostics::entries(conn, &areas, min_level, 200))
    }

    /// Recomputes the stored rollups through the app's own repair path; returns how many releases changed.
    pub fn repair_rollups(&mut self) -> Repaired {
        self.runtime
            .block_on(self.app.repair_rollups())
            .expect("repair rollups")
    }

    /// Corrupts a stored rollup the way a half-written save would, so a repair test starts from real drift.
    pub fn corrupt_rollup(&mut self, release: ReleaseId) {
        self.runtime
            .block_on(dss_core::testing::with_connection(&self.app, move |conn| {
                conn.execute(
                    "UPDATE releases SET filed_count = filed_count + 1 WHERE id = ?1",
                    [release.0],
                )
                .expect("corrupt the rollup");
            }));
    }

    /// Writes a status its counts contradict, the way a hand edit or an old build would leave it.
    pub fn corrupt_status(&mut self, release: ReleaseId) {
        self.runtime
            .block_on(dss_core::testing::with_connection(&self.app, move |conn| {
                conn.execute(
                    "UPDATE releases SET status = 'complete' WHERE id = ?1",
                    [release.0],
                )
                .expect("corrupt the status");
            }));
    }

    /// Queued jobs, by state, as the diagnostics page counts them.
    pub fn job_count(&self, state: &str) -> u32 {
        let state = state.to_owned();
        self.read(move |conn| {
            let count: i64 = conn.query_row(
                "SELECT count(*) FROM jobs WHERE state = ?1",
                [state],
                |row| row.get(0),
            )?;
            Ok(u32::try_from(count).unwrap_or(u32::MAX))
        })
    }

    /// Claims one due job without running it, as a runner that then dies would leave it.
    pub fn claim_one(&mut self) -> dss_core::jobs::ClaimedJob {
        let now = self.clock.now();
        let engine_ready = true;
        match self
            .runtime
            .block_on(dss_core::testing::with_connection(&self.app, move |conn| {
                dss_core::testing::claim(
                    conn,
                    now,
                    RunnerConfig::default().lease,
                    dss_core::jobs::Gates {
                        window_open: true,
                        engine_ready,
                    },
                    dss_core::jobs::Window::ALWAYS_OPEN,
                )
            }))
            .expect("claim")
        {
            dss_core::jobs::Claim::Job(job) => job,
            dss_core::jobs::Claim::Idle { .. } => {
                #[expect(
                    clippy::panic,
                    reason = "testkit helper: a missing job fails the scenario loudly"
                )]
                {
                    panic!("a job should be claimable")
                }
            }
        }
    }

    pub fn settings(&self) -> SettingsView {
        self.runtime
            .block_on(self.app.settings())
            .expect("settings")
    }

    /// Runs a settings command and checks it sent no release notice.
    pub(crate) fn settings_command(
        &mut self,
        label: &str,
        command: impl Future<Output = Result<SettingsView, SettingsError>>,
    ) -> Result<SettingsView, SettingsError> {
        self.settings_command_announcing(label, &[], command)
    }

    pub(crate) fn settings_command_announcing(
        &mut self,
        label: &str,
        expected: &[Notice],
        command: impl Future<Output = Result<SettingsView, SettingsError>>,
    ) -> Result<SettingsView, SettingsError> {
        let result = self.runtime.block_on(command);
        let outcome = match &result {
            Ok(_) => "ok".to_owned(),
            Err(error) => format!("refused: {error}"),
        };
        self.timeline
            .record(self.clock.now(), "user", format!("{label} → {outcome}"));
        // A settings write now announces its own change; this check is about release notices.
        let sent: Vec<Notice> = self
            .drain_notices()
            .into_iter()
            .filter(|notice| *notice != Notice::SettingsChanged)
            .collect();
        let expected = if result.is_ok() { expected } else { &[] };
        assert_eq!(
            sent,
            expected,
            "settings commands change no release, and announce only what they change\n{}",
            self.timeline.render()
        );
        result
    }

    /// The peers holding sources, in the order the release page offers them (S7 shows as that order moving).
    pub fn candidate_peers(&self, release: ReleaseId) -> Vec<String> {
        self.view(release)
            .candidates
            .into_iter()
            .map(|candidate| candidate.peer.0)
            .collect()
    }

    /// How many queues this peer has let expire, as the app remembers it.
    pub fn peer_burns(&self, peer: &str) -> u32 {
        let peer = peer.to_owned();
        self.read(move |conn| {
            let burns: Option<i64> = conn
                .query_row(
                    "SELECT burns FROM peer_queue_expiries WHERE peer = ?1",
                    [peer],
                    |row| row.get(0),
                )
                .optional()?;
            Ok(u32::try_from(burns.unwrap_or(0)).unwrap_or(u32::MAX))
        })
    }

    pub fn view(&self, release: ReleaseId) -> ReleaseDetail {
        self.read(move |conn| get_release(conn, release))
            .expect("the viewed release exists")
    }

    pub fn list(&self) -> Vec<ReleaseSummary> {
        self.read(list_summaries)
    }

    /// The settings row as the queue reads it, for asserting on what a save stored.
    pub fn saved_schedule(&self) -> domain::Schedule {
        self.read(dss_core::settings::stored_schedule)
    }

    /// What asks for a person, as the Needs you page lists it.
    pub fn needs_you(&self) -> Vec<NeedsYouEntry> {
        self.read(needs_you)
    }

    /// One auto pass with the given facts (disk and volumes), then the queue drains. Each hunt or download it
    /// starts is a commit, so the pass is checked the way a user command is.
    pub fn auto_pass(&mut self, facts: &dyn AutoFacts) -> AutoPass {
        let before = self.history_by_release();
        let app = self.app.clone();
        let pass = self
            .runtime
            .block_on(app.auto_pass(facts))
            .expect("auto pass");
        self.timeline.record(
            self.clock.now(),
            "auto",
            format!("pass started {} ({:?})", pass.started, pass.paused),
        );
        let after = self.history_by_release();
        let committed: BTreeSet<ReleaseId> = after
            .iter()
            .filter(|(release, rows)| before.get(*release) != Some(*rows))
            .map(|(release, _)| *release)
            .collect();
        let announced: BTreeSet<ReleaseId> = self
            .drain_notices()
            .into_iter()
            .filter_map(|notice| match notice {
                Notice::ReleaseChanged { release, .. } => Some(release),
                Notice::JobsChanged(_)
                | Notice::EngineChanged
                | Notice::RankingChanged
                | Notice::SettingsChanged => None,
            })
            .collect();
        assert_eq!(
            announced,
            committed,
            "each release the pass changed announces itself once\n{}",
            self.timeline.render()
        );
        self.run_until_idle();
        pass
    }

    /// The Needs you badge and its lanes, counted from the same entries.
    pub fn needs_you_counts(&self) -> NeedsYouCounts {
        needs_you_counts(&self.needs_you())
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
    pub(crate) fn history_rows(&self) -> i64 {
        self.read(|conn| {
            Ok(conn.query_row("SELECT count(*) FROM release_history", [], |row| row.get(0))?)
        })
    }

    pub(crate) fn history_by_release(&self) -> BTreeMap<ReleaseId, i64> {
        self.read(|conn| {
            let mut statement = conn
                .prepare("SELECT release_id, count(*) FROM release_history GROUP BY release_id")?;
            let rows = statement
                .query_map([], |row| Ok((ReleaseId(row.get(0)?), row.get(1)?)))?
                .collect::<Result<_, _>>()?;
            Ok(rows)
        })
    }

    pub(crate) fn release_rollups(&self) -> BTreeMap<ReleaseId, (i64, i64, i64, String)> {
        self.read(|conn| {
            let mut statement = conn.prepare(
                "SELECT id, filed_count, wanted_missing_count, active_transfer_count, status \
                 FROM releases",
            )?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        ReleaseId(row.get(0)?),
                        (
                            row.get(1)?,
                            row.get(2)?,
                            row.get(3)?,
                            row.get::<_, String>(4)?,
                        ),
                    ))
                })?
                .collect::<Result<_, _>>()?;
            Ok(rows)
        })
    }

    /// Runs a lookup to completion. The manual clock only moves when told, and a lookup can stop early, wait out
    /// slskd's gap between "complete" and its answers, or retry a blocked phrase: the future is polled in a loop that
    /// advances the clock one second per turn, so the waits resolve deterministically instead of hanging.
    pub(crate) fn block_on_lookup_with(
        &mut self,
        words: &str,
        mode: domain::lookup::LookupMode,
        catalog: Option<&domain::lookup::CatalogLink>,
        fallbacks: &[String],
    ) -> Result<domain::lookup::Lookup, String> {
        let app = self.app.clone();
        let slskd = Arc::clone(&self.slskd);
        let clock = Arc::clone(&self.clock);
        let words = words.to_owned();
        let catalog = catalog.cloned();
        let fallbacks = fallbacks.to_vec();
        let handle = self.runtime.spawn(async move {
            app.lookup(&*slskd, &words, mode, catalog.as_ref(), &fallbacks)
                .await
        });
        self.runtime
            .block_on(async move {
                while !handle.is_finished() {
                    clock.advance(Duration::from_secs(1));
                    tokio::task::yield_now().await;
                }
                handle.await
            })
            .expect("the lookup task")
            .map_err(|error| error.to_string())
    }

    pub(crate) fn drain_notices(&mut self) -> Vec<Notice> {
        let mut sent = Vec::new();
        while let Ok(notice) = self.notices.try_recv() {
            self.timeline
                .record(self.clock.now(), "notice", format!("{notice:?}"));
            sent.push(notice);
        }
        self.seen.extend(sent.iter().cloned());
        sent
    }

    pub(crate) fn check_notices(
        &mut self,
        release: ReleaseId,
        committed: bool,
        library_disk: bool,
    ) {
        let sent = self.drain_notices();
        let expected = if committed {
            vec![Notice::ReleaseChanged {
                release,
                library_disk,
            }]
        } else {
            Vec::new()
        };
        assert_eq!(
            sent,
            expected,
            "every committed change announces itself exactly once, and nothing else does\n{}",
            self.timeline.render()
        );
    }

    /// Records an app-wide command's outcome on the timeline, like `settings_command` does for settings commands.
    pub(crate) fn settings_outcome<T, E: std::fmt::Display>(
        &mut self,
        label: &str,
        result: &Result<T, E>,
    ) {
        let outcome = match result {
            Ok(_) => "ok".to_owned(),
            Err(error) => format!("refused: {error}"),
        };
        self.timeline
            .record(self.clock.now(), "user", format!("{label} → {outcome}"));
    }

    /// A danger-zone action changes releases through `handle`, so each release it touched announced itself once and
    /// no release it left alone did. The action's own count is the claim; this checks it against the notices.
    pub(crate) fn check_stopped(
        &mut self,
        before: &BTreeMap<ReleaseId, i64>,
        stopped: Option<&dss_core::danger::Stopped>,
    ) {
        let after = self.history_by_release();
        let committed: BTreeSet<ReleaseId> = after
            .iter()
            .filter(|(release, rows)| before.get(*release) != Some(*rows))
            .map(|(release, _)| *release)
            .collect();
        let announced: BTreeSet<ReleaseId> = self
            .drain_notices()
            .into_iter()
            .filter_map(|notice| match notice {
                Notice::ReleaseChanged { release, .. } => Some(release),
                Notice::JobsChanged(_)
                | Notice::EngineChanged
                | Notice::RankingChanged
                | Notice::SettingsChanged => None,
            })
            .collect();
        assert_eq!(
            announced,
            committed,
            "each release the user stopped announces itself once\n{}",
            self.timeline.render()
        );
        if let Some(stopped) = stopped {
            let claimed = usize::try_from(stopped.hunts.saturating_add(stopped.transfers))
                .unwrap_or(usize::MAX);
            assert!(
                claimed >= committed.len(),
                "the action reported {claimed} releases but {} changed\n{}",
                committed.len(),
                self.timeline.render()
            );
        }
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
pub use crate::user::User;

const fn actor(origin: Origin) -> &'static str {
    match origin {
        Origin::User => "user",
        Origin::Auto => "auto",
        Origin::Background => "bg",
    }
}
