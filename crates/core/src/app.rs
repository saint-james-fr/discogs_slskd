use std::collections::HashSet;
use std::sync::Arc;
use std::sync::Mutex;
use std::sync::PoisonError;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::ReleaseId;
use domain::Timestamp;
use domain::schedule::Zone;
use rusqlite::Connection;
use tokio::sync::{Notify, broadcast, watch};

use crate::clock::Clock;
use crate::collection::DiscogsToken;
use crate::engine::EngineState;
use crate::jobs::{JobExecutor, Runner, RunnerConfig};
use crate::release::{Committed, NeedsYouSnapshot};
use crate::secrets::{SecretError, SecretKey, SecretStore};
use crate::store::{Readers, StoreError, Writer};

/// What the UI hears about. Sent after commit, so a listener never sees a change that rolls back.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    /// `library_disk` is true when filed paths or the album folder changed (not for hunt-only updates).
    ReleaseChanged {
        release: ReleaseId,
        library_disk: bool,
    },
    /// A search for the release started or ended: its search activity reads differently. The release itself
    /// did not change.
    JobsChanged(ReleaseId),
    /// The engine's state changed (`App::engine_state`).
    EngineChanged,
    /// The quality floor or the tier order changed: every release's candidates rank and flag differently.
    RankingChanged,
    /// The stored settings changed: every client should reread them rather than keep what it had.
    SettingsChanged,
}

/// Slow listeners lag and resync (`RecvError::Lagged` → invalidate everything) rather than stall writers.
const NOTICE_BUFFER: usize = 1_024;

/// How long a Needs you scan serves the badge and the page before one background scan replaces it.
const NEEDS_YOU_TTL_MS: i64 = 2_000;

/// Background refreshes are incremental; this bounds how long a change nothing announces — a peer's non-sharer
/// memory expiring, or a skip recorded against it on another release, both of which re-rank sources — can stay
/// unseen. One full scan a minute is still far cheaper than one every two seconds.
const NEEDS_YOU_FULL_SCAN_MS: i64 = 60_000;

/// The running core: everything commands, queries and jobs share.
#[derive(Debug, Clone)]
pub struct App {
    writer: Writer,
    readers: Option<Arc<Readers>>,
    clock: Arc<dyn Clock>,
    secrets: Arc<dyn SecretStore>,
    announcer: Announcer,
    /// Search and transfer jobs wait until it is `Ready`.
    engine: watch::Sender<EngineState>,
    /// Bumped when a setting the engine reads changes, so the supervisor restarts with it.
    engine_settings: watch::Sender<u64>,
    /// Set by "Stop Soulseek engine" in the menu (story 2.3). The supervisor runs nothing while it is true, and
    /// starting again rebuilds the plan from the settings.
    engine_paused: watch::Sender<bool>,
    /// The machine's local calendar: the automation window reads it (S11).
    zone: Arc<dyn Zone>,
    /// Manual searches whose results the page can still download from (P6). Memory only: the answers to a question
    /// are worth keeping while the user reads them, not across a restart.
    manual: Arc<Mutex<crate::manual::ManualSearches>>,
    /// What the transfer monitor has seen: when each request started, and how often slskd denied knowing it. Kept
    /// here so the monitor stays a function and a tick can fail a transfer slskd no longer holds.
    transfers: Arc<Mutex<crate::transfer::MonitorMemory>>,
    /// Set by the cleanup page's Stop. The pass checks it between files and folders, so a stop lands within one file
    /// rather than after the whole library; nothing is written when it does.
    cleanup_cancel: Arc<AtomicBool>,
    /// The last Needs you scan. The scan is library-sized; every release notice used to recompute it and hold a
    /// read permit for the whole time.
    needs_you: Arc<Mutex<NeedsYouCache>>,
    /// One background scan at a time, however many clients ask.
    needs_you_refreshing: Arc<AtomicBool>,
    /// Serializes the very first scan, before there is a snapshot to serve.
    needs_you_first: Arc<tokio::sync::Mutex<()>>,
    /// What the next refresh must recompute, marked after commits and job changes and drained by the scan.
    needs_you_dirty: Arc<Mutex<NeedsYouDirty>>,
}

#[derive(Debug, Default)]
struct NeedsYouCache {
    snapshot: Option<Arc<NeedsYouSnapshot>>,
    fresh_until: Option<Timestamp>,
    /// When the snapshot was last computed from the whole library, so the incremental refreshes can be bounded.
    full_scan_at: Option<Timestamp>,
}

/// The releases the next Needs you refresh reloads. Everything else is reused from the previous snapshot, which is
/// what keeps a 10k+ library's scan off the request path.
#[derive(Debug, Default)]
struct NeedsYouDirty {
    releases: HashSet<ReleaseId>,
    /// A new floor or tier order re-ranks every release, so no entry can be reused.
    full: bool,
}

/// Sends what a commit changed. Cheap to clone into a writer closure; both sends are synchronous and never block.
#[derive(Debug, Clone)]
pub(crate) struct Announcer {
    notices: broadcast::Sender<Notice>,
    wake_jobs: Arc<Notify>,
    needs_you_dirty: Arc<Mutex<NeedsYouDirty>>,
}

impl Announcer {
    pub(crate) fn committed(&self, committed: Committed) {
        if committed.changed {
            self.mark_needs_you(committed.release);
            // No subscriber is fine: nobody is looking.
            drop(self.notices.send(Notice::ReleaseChanged {
                release: committed.release,
                library_disk: committed.library_disk,
            }));
        }
        if committed.enqueued {
            self.wake_jobs.notify_one();
        }
    }

    /// For jobs enqueued outside `handle` (syncs, refetches), once their transaction committed.
    pub(crate) fn enqueued(&self) {
        self.wake_jobs.notify_one();
    }

    pub(crate) fn ranking_changed(&self) {
        self.mark_needs_you_all();
        drop(self.notices.send(Notice::RankingChanged));
    }

    pub(crate) fn settings_changed(&self) {
        drop(self.notices.send(Notice::SettingsChanged));
    }

    /// After a claim or a finish committed. A failed search job is a lane's only record, so the release is reloaded
    /// even when the release row itself did not change.
    pub(crate) fn jobs_changed(&self, release: ReleaseId) {
        self.mark_needs_you(release);
        drop(self.notices.send(Notice::JobsChanged(release)));
    }

    fn mark_needs_you(&self, release: ReleaseId) {
        self.needs_you_dirty
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .releases
            .insert(release);
    }

    fn mark_needs_you_all(&self) {
        self.needs_you_dirty
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .full = true;
    }

    pub(crate) async fn job_enqueued(&self) {
        self.wake_jobs.notified().await;
    }
}

impl App {
    /// Reads go through the writer until `with_readers` is called (an in-memory database has no second
    /// connection to read from).
    pub fn new(writer: Writer, clock: Arc<dyn Clock>, secrets: Arc<dyn SecretStore>) -> Self {
        let needs_you_dirty = Arc::new(Mutex::new(NeedsYouDirty::default()));
        Self {
            writer,
            readers: None,
            clock,
            secrets,
            announcer: Announcer {
                notices: broadcast::Sender::new(NOTICE_BUFFER),
                wake_jobs: Arc::new(Notify::new()),
                needs_you_dirty: Arc::clone(&needs_you_dirty),
            },
            engine: watch::Sender::new(EngineState::Starting),
            engine_settings: watch::Sender::new(0),
            engine_paused: watch::Sender::new(false),
            zone: Arc::new(crate::schedule::SystemZone),
            manual: Arc::new(Mutex::new(crate::manual::ManualSearches::default())),
            transfers: Arc::new(Mutex::new(crate::transfer::MonitorMemory::default())),
            cleanup_cancel: Arc::new(AtomicBool::new(false)),
            needs_you: Arc::new(Mutex::new(NeedsYouCache::default())),
            needs_you_refreshing: Arc::new(AtomicBool::new(false)),
            needs_you_first: Arc::new(tokio::sync::Mutex::new(())),
            needs_you_dirty,
        }
    }

    /// Starts a cleanup pass: clears the previous Stop and hands the pass the flag it checks. One pass at a time, so
    /// one flag is enough.
    pub fn start_cleanup(&self) -> Arc<AtomicBool> {
        self.cleanup_cancel.store(false, Ordering::Relaxed);
        Arc::clone(&self.cleanup_cancel)
    }

    /// Stops the running cleanup pass at its next file or folder. It writes nothing and reports itself canceled.
    pub fn cancel_cleanup(&self) {
        self.cleanup_cancel.store(true, Ordering::Relaxed);
    }

    /// A fixed local calendar instead of the machine's: tests and scratch runs that must be reproducible.
    #[must_use]
    pub fn with_zone(mut self, zone: Arc<dyn Zone>) -> Self {
        self.zone = zone;
        self
    }

    #[must_use]
    pub fn with_readers(mut self, readers: Arc<Readers>) -> Self {
        self.readers = Some(readers);
        self
    }

    /// Runs a query. Queries see only committed state.
    pub async fn read<T, F>(&self, query: F) -> Result<T, StoreError>
    where
        T: Send + 'static,
        F: FnOnce(&Connection) -> Result<T, StoreError> + Send + 'static,
    {
        match &self.readers {
            Some(readers) => readers.read(query).await,
            None => self.writer.call(move |conn| query(conn)).await?,
        }
    }

    /// Needs you, served from a short-lived snapshot. The lane scan is library-sized and ran on every release
    /// notice; serving a snapshot while one background scan replaces it keeps that work off the read pool's
    /// critical path and coalesces every client into one scan.
    pub async fn needs_you(&self) -> Result<Arc<NeedsYouSnapshot>, StoreError> {
        let now = self.clock.now();
        let cached = {
            let cache = self
                .needs_you
                .lock()
                .unwrap_or_else(PoisonError::into_inner);
            cache
                .snapshot
                .clone()
                .map(|snapshot| (snapshot, cache.fresh_until))
        };
        if let Some((snapshot, fresh_until)) = cached {
            if fresh_until.is_none_or(|until| now >= until) {
                self.refresh_needs_you();
            }
            return Ok(snapshot);
        }
        // The first read has nothing to serve: one caller computes, the rest wait and reuse it.
        let _first = self.needs_you_first.lock().await;
        if let Some(snapshot) = self.cached_needs_you() {
            return Ok(snapshot);
        }
        let snapshot = Arc::new(self.read(crate::release::needs_you_snapshot).await?);
        self.store_needs_you(Arc::clone(&snapshot), true);
        Ok(snapshot)
    }

    fn cached_needs_you(&self) -> Option<Arc<NeedsYouSnapshot>> {
        self.needs_you
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .snapshot
            .clone()
    }

    fn store_needs_you(&self, snapshot: Arc<NeedsYouSnapshot>, full: bool) {
        let mut cache = self
            .needs_you
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        cache.snapshot = Some(snapshot);
        let now = self.clock.now();
        cache.fresh_until = Some(Timestamp(now.0.saturating_add(NEEDS_YOU_TTL_MS)));
        if full {
            cache.full_scan_at = Some(now);
        }
    }

    /// Takes what the next scan must recompute. Notices that land while the scan runs are left for the next one.
    fn take_needs_you_dirty(&self) -> (HashSet<ReleaseId>, bool) {
        let mut dirty = self
            .needs_you_dirty
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        (
            std::mem::take(&mut dirty.releases),
            std::mem::take(&mut dirty.full),
        )
    }

    /// A scan that failed leaves its releases dirty, so the next refresh tries them again instead of serving a
    /// snapshot that silently forgot them.
    fn restore_needs_you_dirty(&self, releases: HashSet<ReleaseId>, full: bool) {
        let mut dirty = self
            .needs_you_dirty
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        dirty.releases.extend(releases);
        dirty.full |= full;
    }

    fn needs_you_full_scan_due(&self, now: Timestamp) -> bool {
        self.needs_you
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .full_scan_at
            .is_none_or(|at| now.0 >= at.0.saturating_add(NEEDS_YOU_FULL_SCAN_MS))
    }

    /// Replaces the snapshot in the background. A caller always gets the previous one, so a slow scan never waits
    /// in front of a client; a failing scan leaves the old snapshot in place and the next request tries again.
    fn refresh_needs_you(&self) {
        if self
            .needs_you_refreshing
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return;
        }
        let app = self.clone();
        tokio::spawn(async move {
            let _done = RefreshDone(Arc::clone(&app.needs_you_refreshing));
            let previous = app.cached_needs_you();
            let (dirty, marked_full) = app.take_needs_you_dirty();
            let full =
                marked_full || previous.is_none() || app.needs_you_full_scan_due(app.clock.now());
            let scan_previous = previous.clone();
            let scan_dirty = dirty.clone();
            let scan = app
                .read(move |conn| {
                    crate::release::needs_you_update(
                        conn,
                        scan_previous.as_deref(),
                        &scan_dirty,
                        full,
                    )
                })
                .await;
            match scan {
                Ok(snapshot) => app.store_needs_you(Arc::new(snapshot), full),
                Err(error) => {
                    app.restore_needs_you_dirty(dirty, marked_full);
                    tracing::warn!(%error, "refreshing the Needs you snapshot failed");
                }
            }
        });
    }

    pub fn clock(&self) -> &Arc<dyn Clock> {
        &self.clock
    }

    /// The manual-lookup cache. `manual` owns the locking rules; this only hands out the shared cell.
    pub(crate) fn manual_cache(&self) -> &Arc<Mutex<crate::manual::ManualSearches>> {
        &self.manual
    }

    /// What the transfer monitor remembers between ticks. `transfer::monitor` owns the locking rules.
    pub(crate) fn transfer_memory(&self) -> &Arc<Mutex<crate::transfer::MonitorMemory>> {
        &self.transfers
    }

    /// The Discogs token, read from the keychain now: a token changed in Settings applies to the next call.
    pub async fn discogs_token(&self) -> Result<Option<DiscogsToken>, SecretError> {
        let token = self
            .with_secrets(|secrets| secrets.get(SecretKey::DiscogsToken))
            .await?;
        Ok(token.map(DiscogsToken::new))
    }

    /// Keychain calls block (macOS may even ask the user), so they run on the blocking pool.
    pub(crate) async fn with_secrets<T: Send + 'static>(
        &self,
        call: impl FnOnce(&dyn SecretStore) -> Result<T, SecretError> + Send + 'static,
    ) -> Result<T, SecretError> {
        let secrets = Arc::clone(&self.secrets);
        tokio::task::spawn_blocking(move || call(&*secrets))
            .await
            .map_err(|error| SecretError(error.to_string()))?
    }

    pub fn subscribe(&self) -> broadcast::Receiver<Notice> {
        self.announcer.notices.subscribe()
    }

    pub fn runner<E: JobExecutor>(&self, executor: Arc<E>, config: RunnerConfig) -> Runner<E> {
        Runner::new(
            self.writer.clone(),
            Arc::clone(&self.clock),
            self.announcer.clone(),
            executor,
            config,
            self.engine.subscribe(),
            Arc::clone(&self.zone),
        )
    }

    /// The machine's local calendar, used by the automation window (S11).
    pub fn zone(&self) -> &Arc<dyn Zone> {
        &self.zone
    }

    /// The engine supervisor says what slskd is doing. Waiting jobs start once it is ready; a job already
    /// running against a slskd that went away fails and retries.
    pub fn set_engine_state(&self, state: EngineState) {
        let changed = self.engine.send_if_modified(|current| {
            if *current == state {
                false
            } else {
                *current = state;
                true
            }
        });
        if changed {
            drop(self.announcer.notices.send(Notice::EngineChanged));
        }
    }

    pub fn engine_state(&self) -> EngineState {
        self.engine.borrow().clone()
    }

    pub fn watch_engine(&self) -> watch::Receiver<EngineState> {
        self.engine.subscribe()
    }

    pub fn engine_settings(&self) -> watch::Receiver<u64> {
        self.engine_settings.subscribe()
    }

    pub(crate) fn engine_settings_changed(&self) {
        self.engine_settings
            .send_modify(|generation| *generation += 1);
    }

    /// "Stop Soulseek engine" / "Start Soulseek engine" from the menu (story 2.3). Quitting does not stop the engine
    /// on its own path — the process ends — so this is the only deliberate stop, and the only way back.
    pub fn set_engine_paused(&self, paused: bool) {
        self.engine_paused.send_modify(|current| *current = paused);
    }

    pub fn engine_paused(&self) -> bool {
        *self.engine_paused.borrow()
    }

    pub fn watch_engine_paused(&self) -> watch::Receiver<bool> {
        self.engine_paused.subscribe()
    }

    pub(crate) fn writer(&self) -> &Writer {
        &self.writer
    }

    pub(crate) fn announcer(&self) -> Announcer {
        self.announcer.clone()
    }
}

/// Clears the refresh flag even if the scan panics, so a failed background task cannot stop later scans.
struct RefreshDone(Arc<AtomicBool>);

impl Drop for RefreshDone {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}
