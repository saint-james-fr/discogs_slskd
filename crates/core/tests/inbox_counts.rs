//! Needs you counts (traceability `inbox-counts`): the lanes the page lists and the counts the badge uses come
//! from one function, so a filter over them cannot disagree.
#![cfg(test)]

use domain::{
    FoundBy, Lane, Release, ReleaseBuilder, ReleaseId, Source, SourceFile, Timestamp, TrackHunt,
};
use dss_core::release::{NeedsYouCounts, needs_you, needs_you_counts};
use dss_core::store::open_in_memory;
use dss_core::testing::save_release;
use rusqlite::Connection;

/// An mp3 source: below a FLAC floor.
fn lossy_source(peer: &str, tracks: usize) -> Source {
    Source {
        peer: peer.into(),
        directory: format!("Music\\{peer}\\Album"),
        files: (0..tracks)
            .map(|index| SourceFile {
                path: format!(
                    "Music\\{peer}\\Album\\{:02} Track {}.mp3",
                    index + 1,
                    index + 1
                ),
                size: 9_600_000,
                extension: "mp3".into(),
                bit_rate: Some(320),
                bit_depth: None,
                sample_rate: None,
                length_secs: Some(180),
            })
            .collect(),
        free_slot: true,
        upload_speed: 1_000,
        queue_length: 0,
        match_score: 1000,
        found_by: FoundBy::ReleaseSearch,
        rejected_at: None,
    }
}

fn store(releases: Vec<Release>) -> Connection {
    let conn = open_in_memory().unwrap();
    // A FLAC floor, as the settings row holds it (`preferences.quality_floor`).
    conn.execute(
        "INSERT INTO settings (key, value) VALUES ('preferences.quality_floor', 'flac')",
        [],
    )
    .unwrap();
    for release in releases {
        save_release(&conn, None, &release).unwrap();
    }
    conn
}

#[test]
fn the_badge_counts_what_the_lanes_list() {
    let mut under_floor = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2"])
        .hunting(Timestamp(0))
        .build()
        .unwrap();
    under_floor.sources.push(lossy_source("lossy", 2));

    let mut never_found = ReleaseBuilder::new(ReleaseId(2))
        .tracks(&["1"])
        .hunting(Timestamp(0))
        .build()
        .unwrap();
    never_found.tracks[0].hunt = Some(TrackHunt {
        misses: TrackHunt::ROUNDS_BEFORE_NEEDS_YOU,
        next_try_at: Timestamp(1),
    });

    let complete = ReleaseBuilder::new(ReleaseId(3))
        .tracks(&["1"])
        .filed("1", domain::FileId(1))
        .build()
        .unwrap();

    let conn = store(vec![under_floor, never_found, complete]);
    let entries = needs_you(&conn).unwrap();
    let counted = needs_you_counts(&entries);

    let listed = |lane: Lane| {
        u32::try_from(
            entries
                .iter()
                .flat_map(|entry| &entry.lanes)
                .filter(|entry| entry.lane == lane)
                .count(),
        )
        .unwrap()
    };

    assert_eq!(listed(Lane::UnderYourFloor), counted.under_your_floor);
    assert_eq!(listed(Lane::NotFoundYet), counted.not_found_yet);
    assert_eq!(
        counted.badge,
        counted.cant_file + counted.under_your_floor,
        "the badge counts decisions only"
    );
    assert_eq!(counted.under_your_floor, 2, "two tracks with an mp3 only");
    assert_eq!(counted.not_found_yet, 1);
    assert_eq!(counted.badge, 2);
    assert_eq!(entries.len(), 2, "the complete release asks for nothing");
}

/// The store, not the domain, decides whether a search "failed": it is the job row that says so, and a search that
/// ran and found nothing must not be mistaken for one that could not run.
#[test]
fn a_failed_search_job_puts_the_release_in_search_stopped() {
    let never_found = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .hunting(Timestamp(0))
        .build()
        .unwrap();

    let conn = store(vec![never_found]);
    // A search job that gave up, as `queue::finish` leaves it when every attempt failed.
    conn.execute(
        "INSERT INTO jobs (kind, release_id, payload, origin, priority, slot_group, state, run_after,
                           attempts, max_attempts, last_error)
         VALUES ('release_search', 1, '{}', 'user', 0, 'search', 'failed', 0, 3, 3, 'engine unreachable')",
        [],
    )
    .unwrap();

    let entries = needs_you(&conn).unwrap();
    let lanes: Vec<Lane> = entries[0].lanes.iter().map(|entry| entry.lane).collect();
    assert!(
        lanes.contains(&Lane::SearchStopped),
        "a failed search job is a stopped search: {lanes:?}"
    );
    assert_eq!(needs_you_counts(&entries).search_stopped, 1);
}

#[test]
fn a_search_that_ran_and_found_nothing_is_not_search_stopped() {
    let mut never_found = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1"])
        .hunting(Timestamp(0))
        .build()
        .unwrap();
    // Listed under "searched, no match" — the informational lane — with no failed job behind it.
    never_found.tracks[0].hunt = Some(TrackHunt {
        misses: TrackHunt::ROUNDS_BEFORE_NEEDS_YOU,
        next_try_at: Timestamp(1),
    });

    let conn = store(vec![never_found]);
    let entries = needs_you(&conn).unwrap();
    let lanes: Vec<Lane> = entries[0].lanes.iter().map(|entry| entry.lane).collect();
    assert_eq!(
        lanes,
        [Lane::NotFoundYet],
        "nothing failed, so nothing is stopped"
    );
    assert_eq!(needs_you_counts(&entries).search_stopped, 0);
}

#[test]
fn a_release_with_nothing_missing_is_not_listed() {
    let complete = ReleaseBuilder::new(ReleaseId(1))
        .tracks(&["1", "2"])
        .filed("1", domain::FileId(1))
        .filed("2", domain::FileId(2))
        .build()
        .unwrap();

    let conn = store(vec![complete]);
    assert!(needs_you(&conn).unwrap().is_empty());
    assert_eq!(needs_you_counts(&[]), NeedsYouCounts::default());
}
