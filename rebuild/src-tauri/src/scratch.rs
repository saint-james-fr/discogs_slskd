//! `just scratch`: seeded releases and the job runner with recorded ports, in `rebuild/data/scratch`.

use std::sync::Arc;

use dss_core::App;
use dss_core::jobs::{Origin, RunnerConfig};
use dss_core::release::list_summaries;
use dss_testkit::{PendingPorts, release};
use tokio_util::sync::CancellationToken;
use tracing::{error, info};

pub(crate) async fn run(app: App, cancel: CancellationToken) {
    if let Err(failure) = seed(&app).await {
        error!(%failure, "seeding scratch releases failed");
    }
    let (executor, mut ran) = PendingPorts::new();
    let runner = app.runner(Arc::new(executor), RunnerConfig::default());
    let log = tokio::spawn(async move {
        while let Some(payload) = ran.recv().await {
            info!(?payload, "scratch job recorded");
        }
    });
    if let Err(failure) = runner.run(cancel).await {
        error!(%failure, "scratch job runner stopped");
    }
    log.abort();
}

async fn seed(app: &App) -> anyhow::Result<()> {
    if !app.read(list_summaries).await?.is_empty() {
        return Ok(());
    }
    let fixtures = [
        release(
            1001,
            "Broadcast - Tender Buttons",
            &["1", "2", "3", "4", "5"],
        ),
        release(
            1002,
            "Stereolab - Dots and Loops",
            &["A1", "A2", "B1", "B2"],
        ),
        release(1003, "Boards of Canada - Geogaddi", &["1", "2", "3"]),
    ];
    for fixture in fixtures {
        app.sync_release(fixture, Origin::Auto).await?;
    }
    info!("seeded scratch releases");
    Ok(())
}
