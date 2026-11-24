//! Statistics (`statistics`, `statistics-accounting`): the counts agree with the rollup, and every release lands in
//! exactly one accounting bucket.
#![cfg(test)]

use domain::{Release, ReleaseBuilder, ReleaseId, ReleaseStatus, Scope, Timestamp};
use dss_core::stats::{Accounting, statistics};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;
use rusqlite::Connection;

fn library() -> Connection {
    let conn = open_in_memory().unwrap();
    let releases: Vec<Release> = vec![
        // In the library: every track filed.
        ReleaseBuilder::new(ReleaseId(1))
            .tracks(&["1", "2"])
            .filed("1", domain::FileId(1))
            .filed("2", domain::FileId(2))
            .build()
            .unwrap(),
        // Never hunted.
        ReleaseBuilder::new(ReleaseId(2))
            .tracks(&["1"])
            .build()
            .unwrap(),
        // Hunting.
        ReleaseBuilder::new(ReleaseId(3))
            .tracks(&["1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap(),
        // Skipped: a person has to change something.
        ReleaseBuilder::new(ReleaseId(4))
            .tracks(&["1"])
            .unwanted("1")
            .skipped(Timestamp(1))
            .build()
            .unwrap(),
        // A wantlist release, also complete, so scope counts are exercised.
        ReleaseBuilder::new(ReleaseId(5))
            .scope(Scope::Wantlist)
            .tracks(&["1"])
            .filed("1", domain::FileId(3))
            .build()
            .unwrap(),
    ];
    for release in &releases {
        save_release(&conn, None, release).unwrap();
    }
    conn
}

#[test]
fn statistics_match_rollup() {
    let conn = library();
    let stats = statistics(&conn).unwrap();

    assert_eq!(stats.accounting.total, 5);

    // The funnel lists every status, zeros included, so the page's chart keeps its shape.
    assert_eq!(stats.funnel.len(), 7);
    let count_of = |status: ReleaseStatus| {
        stats
            .funnel
            .iter()
            .find(|(row, _)| *row == status)
            .map_or(0, |(_, count)| *count)
    };
    assert_eq!(count_of(ReleaseStatus::Complete), 2);
    assert_eq!(count_of(ReleaseStatus::NotHunted), 1);
    assert_eq!(count_of(ReleaseStatus::Hunting), 1);
    assert_eq!(count_of(ReleaseStatus::NothingWanted), 1);
    assert_eq!(count_of(ReleaseStatus::CandidatesFound), 0);

    // Scopes agree with the same rows.
    let scope_of = |scope: Scope| {
        stats
            .by_scope
            .iter()
            .find(|(row, _)| *row == scope)
            .map_or(0, |(_, count)| *count)
    };
    assert_eq!(scope_of(Scope::Collection), 4);
    assert_eq!(scope_of(Scope::Wantlist), 1);
}

#[test]
fn every_release_lands_in_exactly_one_accounting_bucket() {
    let conn = library();
    let accounting = statistics(&conn).unwrap().accounting;

    assert!(
        accounting.sums(),
        "the buckets add up to the total: {accounting:?}"
    );
    assert_eq!(accounting.in_library, 2);
    assert_eq!(accounting.not_hunted, 1);
    assert_eq!(accounting.working, 1, "hunting counts as the app working");
    assert_eq!(
        accounting.waiting_on_you, 1,
        "nothing wanted asks for a person"
    );
    assert_eq!(accounting.searched_no_match, 0);
}

#[test]
fn an_empty_library_has_no_releases_and_no_buckets() {
    let conn = open_in_memory().unwrap();
    let stats = statistics(&conn).unwrap();

    assert_eq!(stats.accounting, Accounting::default());
    assert!(stats.accounting.sums());
    assert_eq!(stats.funnel.len(), 7, "the funnel still has its shape");
    assert!(stats.funnel.iter().all(|(_, count)| *count == 0));
}

#[test]
fn the_accounting_survives_a_library_with_every_status() {
    // One release per status, so nothing is left out of the buckets by accident.
    let conn = open_in_memory().unwrap();
    let mut id = 0_i64;
    let mut next = || {
        id += 1;
        ReleaseId(id)
    };
    let releases = vec![
        ReleaseBuilder::new(next()).build().unwrap(), // no tracks
        ReleaseBuilder::new(next())
            .tracks(&["1"])
            .unwanted("1")
            .skipped(Timestamp(1))
            .build()
            .unwrap(), // skipped
        ReleaseBuilder::new(next())
            .tracks(&["1"])
            .filed("1", domain::FileId(1))
            .build()
            .unwrap(), // complete
        ReleaseBuilder::new(next())
            .tracks(&["1"])
            .hunting(Timestamp(0))
            .transfer("t", "1", "peer", domain::TransferState::Requested)
            .build()
            .unwrap(), // transferring
        ReleaseBuilder::new(next())
            .tracks(&["1"])
            .hunting(Timestamp(0))
            .source("peer", &["1"])
            .build()
            .unwrap(), // candidates found
        ReleaseBuilder::new(next())
            .tracks(&["1"])
            .hunting(Timestamp(0))
            .build()
            .unwrap(), // hunting
        ReleaseBuilder::new(next()).tracks(&["1"]).build().unwrap(), // not hunted
    ];
    for release in &releases {
        save_release(&conn, None, release).unwrap();
    }

    let accounting = statistics(&conn).unwrap().accounting;
    assert!(accounting.sums(), "{accounting:?}");
    assert_eq!(accounting.total, 7);
    assert_eq!(accounting.in_library, 1);
    assert_eq!(accounting.working, 3, "transferring, candidates, hunting");
    assert_eq!(accounting.waiting_on_you, 2, "no tracks, nothing wanted");
    assert_eq!(accounting.not_hunted, 1);
}
