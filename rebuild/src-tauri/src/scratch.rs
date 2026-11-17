//! `just scratch`: seeded releases and the job runner against `FakeDiscogs`, in `rebuild/data/scratch`.

use std::sync::Arc;

use dss_core::jobs::{Origin, RunnerConfig};
use dss_core::release::list_summaries;
use dss_core::{App, Executor};
use dss_testkit::{FakeDiscogs, RecordedEngine, release};
use tokio_util::sync::CancellationToken;
use tracing::{error, info};

pub(crate) async fn run(app: App, cancel: CancellationToken) {
    let discogs = Arc::new(FakeDiscogs::default());
    if let Err(failure) = seed(&app, &discogs).await {
        error!(%failure, "seeding scratch releases failed");
    }
    let executor = Executor::new(app.clone(), discogs, Arc::new(RecordedEngine));
    let runner = app.runner(Arc::new(executor), RunnerConfig::default());
    if let Err(failure) = runner.run(cancel).await {
        error!(%failure, "scratch job runner stopped");
    }
}

async fn seed(app: &App, discogs: &FakeDiscogs) -> anyhow::Result<()> {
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
    for fixture in &fixtures {
        discogs.add(fixture);
    }
    if !app.read(list_summaries).await?.is_empty() {
        return Ok(());
    }
    for fixture in fixtures {
        app.list_release(fixture.listed, Origin::Background).await?;
    }
    info!("seeded scratch releases");
    Ok(())
}
