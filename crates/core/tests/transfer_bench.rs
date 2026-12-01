//! Writer throughput when a poll wave reports progress on every active transfer (M3-U6).
#![cfg(test)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use domain::{Input, ReleaseBuilder, ReleaseId, Timestamp, TransferId, TransferState};
use dss_core::App;
use dss_core::clock::ManualClock;
use dss_core::jobs::Origin;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::{save_release, with_connection};
use dss_testkit::MemorySecrets;
use tokio::runtime::Runtime;

/// Matches the transfer monitor's poll interval in the plan stop condition.
const POLL_INTERVAL: Duration = Duration::from_secs(3);
const ACTIVE_TRANSFERS: usize = 200;

fn app() -> App {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    App::new(
        writer,
        Arc::new(ManualClock::new(Timestamp(1_000_000))),
        Arc::new(MemorySecrets::default()),
    )
}

#[test]
#[expect(clippy::disallowed_methods, reason = "measures wall time on purpose")]
fn transfer_observations_keep_up_with_polling() {
    let app = app();
    let runtime = Runtime::new().expect("tokio");

    runtime.block_on(async {
        with_connection(&app, |conn| {
            for id in 1_i64..=i64::try_from(ACTIVE_TRANSFERS).expect("count fits i64") {
                let release = ReleaseBuilder::new(ReleaseId(id))
                    .tracks(&["1"])
                    .transfer(
                        &format!("{id}:1"),
                        "1",
                        "peer",
                        TransferState::InProgress { bytes: 1 },
                    )
                    .source("peer", &["1"])
                    .build()
                    .expect("valid release");
                save_release(conn, None, &release).expect("save release");
            }
        })
        .await;

        let started = Instant::now();
        for id in 1_i64..=i64::try_from(ACTIVE_TRANSFERS).expect("count fits i64") {
            let transfer = TransferId(format!("{id}:1"));
            let bytes = u64::try_from(id).unwrap().saturating_mul(1024);
            app.handle(
                ReleaseId(id),
                Input::TransferObserved {
                    transfer,
                    state: TransferState::InProgress { bytes },
                },
                Origin::Background,
            )
            .await
            .expect("progress observation");
        }
        let elapsed = started.elapsed();

        let budget = if cfg!(debug_assertions) {
            POLL_INTERVAL * 10
        } else {
            POLL_INTERVAL
        };
        assert!(
            elapsed < budget,
            "one poll wave of {ACTIVE_TRANSFERS} observations took {elapsed:?}; budget {budget:?}"
        );
    });
}
