//! Search jobs under the app's concurrent runner, where the World's one-at-a-time runner can't see a search
//! mid-flight: two at once, what the list reads meanwhile, and the deadline.
#![cfg(test)]

use std::sync::Arc;
use std::time::Duration;

use domain::{Catalog, JobPayload, Release, ReleaseBuilder, ReleaseId, Timestamp};
use dss_core::clock::{Clock, ManualClock, SystemClock};
use dss_core::engine::EngineState;
use dss_core::jobs::{Origin, RunnerConfig};
use dss_core::release::{SearchActivity, get_release, list_summaries};
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{enqueue, save_release, wake_runner, with_connection};
use dss_core::{App, Executor};
use dss_testkit::{FakeDiscogs, FakePeer, FakeSlskd, MemorySecrets};
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

/// A deadlock guard, not a wait: every test finishes in milliseconds when correct.
const GUARD: Duration = Duration::from_secs(10);

struct Running {
    app: App,
    clock: Arc<ManualClock>,
    slskd: Arc<FakeSlskd>,
    cancel: CancellationToken,
    runner: JoinHandle<()>,
}

/// The app's runner over `FakeSlskd`, with slskd ready.
fn start(slskd: FakeSlskd) -> Running {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    let clock = Arc::new(ManualClock::new(Timestamp(1_000_000)));
    let app = App::new(
        writer,
        Arc::clone(&clock) as Arc<dyn Clock>,
        Arc::new(MemorySecrets::default()),
    );
    app.set_engine_state(EngineState::Ready);
    let slskd = Arc::new(slskd);
    let executor = Executor::new(
        app.clone(),
        Arc::new(FakeDiscogs::default()),
        Arc::clone(&slskd),
    );
    let runner = app.runner(Arc::new(executor), RunnerConfig::default());
    let cancel = CancellationToken::new();
    let runner = {
        let cancel = cancel.clone();
        tokio::spawn(async move { runner.run(cancel).await.unwrap() })
    };
    Running {
        app,
        clock,
        slskd,
        cancel,
        runner,
    }
}

impl Running {
    async fn stop(self) {
        self.cancel.cancel();
        tokio::time::timeout(GUARD, self.runner)
            .await
            .unwrap()
            .unwrap();
    }

    /// A hunted release, its search queued as the hunt would.
    async fn hunted(&self, id: i64, artist: &str, title: &str) -> ReleaseId {
        let release: Release = ReleaseBuilder::new(ReleaseId(id))
            .catalog(Catalog {
                artist: artist.into(),
                title: title.into(),
                ..Catalog::default()
            })
            .tracks(&["1", "2"])
            .hunting(Timestamp(0))
            .build()
            .unwrap();
        let id = release.id;
        with_connection(&self.app, move |conn| {
            save_release(conn, None, &release)?;
            enqueue(
                conn,
                &JobPayload::ReleaseSearch { release: id },
                Origin::User,
                Timestamp(0),
            )
        })
        .await
        .unwrap();
        wake_runner(&self.app);
        id
    }

    async fn activity(&self) -> Vec<(ReleaseId, SearchActivity)> {
        let mut rows: Vec<_> = self
            .app
            .read(list_summaries)
            .await
            .unwrap()
            .into_iter()
            .map(|row| (row.id, row.search))
            .collect();
        rows.sort_by_key(|row| row.0);
        rows
    }

    async fn candidates(&self, release: ReleaseId) -> usize {
        self.app
            .read(move |conn| get_release(conn, release))
            .await
            .unwrap()
            .unwrap()
            .candidates
            .len()
    }
}

/// Waits in wall time for something the runner does on its own, running `step` between looks.
async fn until(mut step: impl FnMut(), mut done: impl AsyncFnMut() -> bool) {
    let wall = SystemClock;
    let deadline = wall.now().plus(GUARD);
    while !done().await {
        assert!(wall.now() < deadline, "gave up waiting");
        step();
        wall.sleep_until(wall.now().plus(Duration::from_millis(5)))
            .await;
    }
}

fn sharing(peer: &str, artist: &str, title: &str) -> FakePeer {
    FakePeer::new(peer).sharing_album(
        &format!("Music\\{artist}\\{title}"),
        &["Track 1", "Track 2"],
        "flac",
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn two_searches_run_at_once() {
    let slskd = FakeSlskd::default();
    slskd.add_peer(sharing("p", "Broadcast", "Haha Sound"));
    slskd.hold_searches();
    let running = start(slskd);
    let first = running.hunted(1, "Broadcast", "Haha Sound").await;
    let second = running.hunted(2, "Broadcast", "Tender Buttons").await;
    let third = running.hunted(3, "Stereolab", "Dots and Loops").await;

    until(|| {}, async || running.slskd.running().len() == 2).await;

    assert_eq!(
        running.activity().await,
        [
            (first, SearchActivity::Searching),
            (second, SearchActivity::Searching),
            (third, SearchActivity::Queued),
        ],
        "slskd runs two searches at once; the third waits for a slot"
    );

    running.slskd.release_searches();
    running.clock.advance(Duration::from_secs(1));
    until(
        || {},
        async || {
            running
                .activity()
                .await
                .iter()
                .all(|(_, activity)| *activity == SearchActivity::Idle)
        },
    )
    .await;

    assert_eq!(running.candidates(first).await, 1);
    assert_eq!(running.slskd.searches(), Vec::<String>::new());
    running.stop().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_search_past_its_deadline_is_stopped_and_its_answers_kept() {
    let slskd = FakeSlskd::default();
    slskd.add_peer(sharing("p", "Broadcast", "Haha Sound"));
    slskd.hold_searches();
    let running = start(slskd);
    let release = running.hunted(1, "Broadcast", "Haha Sound").await;
    until(|| {}, async || running.slskd.running().len() == 1).await;

    // Past twice the 15 s idle window plus 10 s, the job stops the search.
    until(
        || running.clock.advance(Duration::from_secs(1)),
        async || {
            running
                .slskd
                .requests()
                .iter()
                .any(|r| r.starts_with("stop "))
        },
    )
    .await;
    until(|| {}, async || running.candidates(release).await == 1).await;
    assert!(
        running.clock.now() >= Timestamp(1_000_000 + 40_000),
        "not stopped before the deadline"
    );

    assert_eq!(running.slskd.searches(), Vec::<String>::new());
    running.stop().await;
}
