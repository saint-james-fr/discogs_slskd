//! The engine supervisor in External mode, against `FakeSlskd`: it follows the settings, keeps `App`'s engine
//! state current, and opens the job gate only while slskd is logged in. Sidecar runs are in `engine_sidecar`.
#![cfg(test)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use domain::Timestamp;
use dss_core::App;
use dss_core::clock::{Clock, ManualClock};
use dss_core::engine::{EngineSlskd, EngineState, Host, Missing, run_engine, set_startup_grace};
use dss_core::slskd::{Slskd, SlskdError};
use dss_core::store::{Writer, open_in_memory};
use dss_core::{Notice, settings::Folders};
use dss_testkit::{FakeConnect, FakeSlskd, MemorySecrets};
use tokio::task::JoinHandle;
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;

/// A hang guard, not a wait.
const GUARD: Duration = Duration::from_secs(10);
const LINK_POLL: Duration = Duration::from_secs(5);

struct Running {
    app: App,
    clock: Arc<ManualClock>,
    slskd: Arc<FakeSlskd>,
    connect: FakeConnect,
    client: Arc<EngineSlskd<Arc<FakeSlskd>>>,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

impl Running {
    fn start() -> Self {
        let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
        let clock = Arc::new(ManualClock::new(Timestamp(0)));
        let app = App::new(
            writer,
            Arc::clone(&clock) as Arc<dyn Clock>,
            Arc::new(MemorySecrets::default()),
        );
        let slskd = Arc::new(FakeSlskd::default());
        let connect = FakeConnect::new(Arc::clone(&slskd));
        let client = Arc::new(EngineSlskd::default());
        let cancel = CancellationToken::new();
        let host = Host {
            spawn: true,
            binary: PathBuf::from("/nowhere/slskd"),
            app_dir: PathBuf::from("/nowhere/data"),
            parent: 1,
        };
        let task = tokio::spawn({
            let (app, connect, client, cancel) = (
                app.clone(),
                connect.clone(),
                Arc::clone(&client),
                cancel.clone(),
            );
            async move { run_engine(app, host, connect, &client, cancel).await }
        });
        Self {
            app,
            clock,
            slskd,
            connect,
            client,
            cancel,
            task,
        }
    }

    async fn reaches(&self, expected: &EngineState) {
        let mut engine = self.app.watch_engine();
        let reached = timeout(GUARD, engine.wait_for(|state| state == expected)).await;
        assert!(
            reached.is_ok(),
            "never reached {expected:?}; still {:?}",
            self.app.engine_state()
        );
    }

    /// The link is asked again every `LINK_POLL`; time moves until the state reads `expected`.
    async fn polls_until(&self, expected: &EngineState) {
        let mut engine = self.app.watch_engine();
        for _ in 0..50 {
            self.clock.advance(LINK_POLL);
            if timeout(
                Duration::from_millis(100),
                engine.wait_for(|state| state == expected),
            )
            .await
            .is_ok()
            {
                return;
            }
        }
        panic!(
            "never reached {expected:?}; still {:?}",
            self.app.engine_state()
        );
    }

    async fn use_external(&self) {
        self.app
            .use_external_engine(&self.connect, "http://nas:5030", "nas-key")
            .await
            .unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn the_engine_waits_for_settings_then_follows_the_external_slskd() {
    let engine = Running::start();
    let mut notices = engine.app.subscribe();
    engine
        .reaches(&EngineState::NotSetUp(Missing::Folders))
        .await;
    assert!(!engine.app.engine_state().is_ready());

    engine.use_external().await;

    engine.reaches(&EngineState::Ready).await;
    assert!(engine.app.engine_state().is_ready());
    // Once to check it before saving, once to run it.
    assert_eq!(engine.connect.addresses(), ["http://nas:5030/"; 2]);
    assert!(engine.client.server().await.unwrap().logged_in);
    let mut announced = Vec::new();
    while let Ok(notice) = notices.try_recv() {
        announced.push(notice);
    }
    assert!(announced.contains(&Notice::EngineChanged), "{announced:?}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_failing_link_stays_starting_through_the_startup_grace() {
    set_startup_grace(Duration::from_secs(20));
    let engine = Running::start();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    // From a fresh run with slskd still down, the first 20 s read "Starting", then the failure is reported.
    engine.app.set_engine_paused(true);
    engine.reaches(&EngineState::Stopped).await;
    engine.slskd.set_up(false);
    engine.app.set_engine_paused(false);
    for _ in 0..3 {
        engine.clock.advance(LINK_POLL);
        engine.reaches(&EngineState::Starting).await;
    }
    engine
        .polls_until(&EngineState::Unreachable {
            reason: "slskd is unreachable: connection refused".to_owned(),
        })
        .await;
    set_startup_grace(Duration::ZERO);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_logged_out_slskd_closes_the_gate_until_it_signs_in_again() {
    let engine = Running::start();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    engine.slskd.set_logged_in(false);
    engine
        .polls_until(&EngineState::NotSignedIn {
            state: "None".to_owned(),
        })
        .await;
    assert!(!engine.app.engine_state().is_ready());

    engine.slskd.set_logged_in(true);
    engine.polls_until(&EngineState::Ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_refused_key_and_a_vanished_slskd_are_told_apart() {
    let engine = Running::start();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    engine.slskd.fail_next(SlskdError::Unauthorized);
    engine.polls_until(&EngineState::KeyRejected).await;

    engine.slskd.set_up(false);
    engine
        .polls_until(&EngineState::Unreachable {
            // The first 20 s of the run are the startup grace, so the failure is reported after it.
            reason: "slskd is unreachable: connection refused".to_owned(),
        })
        .await;

    engine.slskd.set_up(true);
    engine.polls_until(&EngineState::Ready).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn switching_back_to_the_bundled_slskd_lets_go_of_the_external_one() {
    let engine = Running::start();
    engine
        .app
        .save_folders(Folders {
            downloads: PathBuf::from("/music/downloads"),
            incomplete: PathBuf::from("/music/incomplete"),
            library: PathBuf::from("/music/library"),
        })
        .await
        .unwrap();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    engine.app.use_bundled_engine().await.unwrap();

    engine
        .reaches(&EngineState::NotSetUp(Missing::Account))
        .await;
    assert!(matches!(
        engine.client.server().await,
        Err(SlskdError::Unreachable(_))
    ));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_deliberate_stop_pauses_the_engine_and_starting_again_brings_it_back() {
    let engine = Running::start();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    engine.app.set_engine_paused(true);

    engine.reaches(&EngineState::Stopped).await;
    assert!(
        matches!(
            engine.client.server().await,
            Err(SlskdError::Unreachable(_))
        ),
        "the client points nowhere while the engine is stopped"
    );

    engine.app.set_engine_paused(false);

    engine.reaches(&EngineState::Ready).await;
    assert!(
        engine.app.engine_state().is_ready(),
        "the same settings run again, with no change to them"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn stopping_the_app_stops_the_engine() {
    let engine = Running::start();
    engine.use_external().await;
    engine.reaches(&EngineState::Ready).await;

    engine.cancel.cancel();
    timeout(GUARD, engine.task).await.unwrap().unwrap();

    assert_eq!(engine.app.engine_state(), EngineState::Stopped);
    assert!(matches!(
        engine.client.server().await,
        Err(SlskdError::Unreachable(_))
    ));
}
