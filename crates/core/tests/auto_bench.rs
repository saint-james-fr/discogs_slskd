//! An auto pass over a large library (M4, `perf-improvements`): planning must stay cheap enough that a pass every
//! 30 seconds costs nothing noticeable.
#![cfg(test)]

use std::sync::Arc;
use std::time::{Duration, Instant};

use domain::auto_plan::{Facts, plan};
use domain::{ReleaseId, ReleaseStatus, Timestamp};
use dss_core::App;
use dss_core::clock::ManualClock;
use dss_core::store::{Writer, open_in_memory};
use dss_core::testing::with_connection;
use dss_testkit::MemorySecrets;
use tokio::runtime::Runtime;

/// A library this size is the plan's stated ceiling for "the list stays fast" work.
const RELEASES: usize = 50_000;

fn app() -> App {
    let (writer, _thread) = Writer::spawn(open_in_memory().unwrap()).unwrap();
    App::new(
        writer,
        Arc::new(ManualClock::new(Timestamp(1_000_000))),
        Arc::new(MemorySecrets::default()),
    )
}

/// Planning is pure: the whole cost is choosing which of the releases a stage feeds. The budget matches the
/// library list's, since a pass reads the same rows.
#[test]
#[expect(clippy::disallowed_methods, reason = "measures wall time on purpose")]
fn an_auto_pass_plans_fifty_thousand_releases_within_the_list_budget() {
    let scoped: Vec<domain::Scoped> = (0..RELEASES)
        .map(|index| domain::Scoped {
            id: ReleaseId(i64::try_from(index).unwrap_or(0) + 1),
            // A realistic mix: most not hunted, some with candidates, some already filed.
            status: match index % 3 {
                0 => ReleaseStatus::NotHunted,
                1 => ReleaseStatus::CandidatesFound,
                _ => ReleaseStatus::Complete,
            },
            in_collection: true,
        })
        .collect();
    let facts = Facts {
        search_on: true,
        transfer_on: true,
        blocked: None,
    };

    let started = Instant::now();
    let result = plan(facts, &scoped);
    let elapsed = started.elapsed();

    // Release builds get the real budget; a debug build only catches an accidental quadratic.
    let budget = Duration::from_millis(if cfg!(debug_assertions) { 50 } else { 5 });
    assert!(elapsed < budget, "planning took {elapsed:?}");
    assert!(
        !result.actions.is_empty(),
        "the mix has releases each stage should feed"
    );
}

/// The same pass through the store, which is what the app's loop actually runs: reading the scoped rows is the part
/// that can get slow as the library grows.
#[test]
#[expect(clippy::disallowed_methods, reason = "measures wall time on purpose")]
fn the_auto_scope_query_stays_fast_with_fifty_thousand_releases() {
    let app = app();
    let runtime = Runtime::new().expect("tokio");

    runtime.block_on(async {
        with_connection(&app, |conn| {
            let mut statement = conn
                .prepare(
                    "INSERT INTO releases (discogs_id, artist, title, genres, styles, scope, tracklist_fetched,
                    hunt, track_count, wanted_count, filed_count, wanted_missing_count, active_transfer_count,
                    source_count, status) VALUES (?, ?, ?, '[]', '[]', 'collection', 1, 'not_hunted', 2, 2, 0, 2, 0, 0, 'not_hunted')",
                )
                .unwrap();
            for index in 0..RELEASES {
                statement
                    .execute((
                        i64::try_from(index).unwrap_or(0) + 1,
                        format!("Artist {index:05}"),
                        format!("Album {index:05}"),
                    ))
                    .unwrap();
            }
        })
        .await;

        let query = dss_core::release::ListQuery {
            scope: Some(domain::Scope::Collection),
            ..dss_core::release::ListQuery::default()
        };
        let started = Instant::now();
        let scoped = app
            .read(move |conn| dss_core::testing::auto_scope(conn, &query))
            .await
            .unwrap();
        let elapsed = started.elapsed();

        let budget = Duration::from_millis(if cfg!(debug_assertions) { 500 } else { 50 });
        assert!(elapsed < budget, "the scope query took {elapsed:?}");
        assert_eq!(scoped.len(), RELEASES);
    });
}
