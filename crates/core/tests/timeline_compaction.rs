//! S6 compaction of stored history (`timeline_compaction`): old runs of attempts become one row, and a second pass
//! changes nothing.
#![cfg(test)]

use domain::{History, ReleaseId, Timestamp};
use dss_core::release::{Compacted, compact_release, releases_with_old_entries};
use dss_core::store::open_in_memory;
use rusqlite::Connection;

const DAY: i64 = 24 * 60 * 60 * 1_000;

fn store(rows: &[(i64, History)]) -> Connection {
    let conn = open_in_memory().unwrap();
    conn.execute(
        "INSERT INTO releases (discogs_id, artist, title, genres, styles, scope, tracklist_fetched, hunt,
            track_count, wanted_count, filed_count, wanted_missing_count, active_transfer_count, source_count, status)
         VALUES (1, 'Broadcast', 'Tender Buttons', '[]', '[]', 'collection', 1, 'not_hunted', 2, 2, 0, 2, 0, 0,
            'not_hunted')",
        [],
    )
    .unwrap();
    for (at, entry) in rows {
        conn.execute(
            "INSERT INTO release_history (release_id, at, entry) VALUES (1, ?1, ?2)",
            (*at, serde_json::to_string(entry).unwrap()),
        )
        .unwrap();
    }
    conn
}

fn searched(query: &str) -> History {
    History::Searched {
        track: None,
        query: query.to_owned(),
        found: 1,
        hidden: 0,
    }
}

fn entries(conn: &Connection) -> Vec<History> {
    let mut statement = conn
        .prepare("SELECT entry FROM release_history ORDER BY at, id")
        .unwrap();
    statement
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .map(|text| serde_json::from_str(&text.unwrap()).unwrap())
        .collect()
}

#[test]
fn timeline_compaction() {
    let now = Timestamp(200 * DAY);
    let old = now.0 - 150 * DAY;
    let conn = store(&[
        (old, searched("one")),
        (old + DAY, searched("two")),
        (old + 2 * DAY, searched("three")),
        // A recent search stays whole.
        (now.0 - DAY, searched("recent")),
    ]);

    let done = compact_release(&conn, ReleaseId(1), now).unwrap();

    assert_eq!(done.summaries, 1, "one run of old searches");
    assert_eq!(done.removed, 3);
    let remaining = entries(&conn);
    assert_eq!(remaining.len(), 2, "the summary and the recent search");
    assert!(
        remaining
            .iter()
            .any(|entry| matches!(entry, History::Compacted { attempts, .. } if *attempts == 3)),
        "the summary says how many it stands for"
    );
    assert!(
        remaining
            .iter()
            .any(|entry| matches!(entry, History::Searched { query, .. } if query == "recent")),
        "a recent search keeps its own row"
    );
}

#[test]
fn a_second_pass_changes_nothing() {
    let now = Timestamp(200 * DAY);
    let old = now.0 - 150 * DAY;
    let conn = store(&[(old, searched("one")), (old + DAY, searched("two"))]);

    compact_release(&conn, ReleaseId(1), now).unwrap();
    let after_first = entries(&conn).len();
    let again = compact_release(&conn, ReleaseId(1), now).unwrap();

    assert_eq!(again.summaries, 0, "nothing left to compact");
    assert_eq!(again.removed, 0);
    assert_eq!(entries(&conn).len(), after_first);
}

#[test]
fn recent_history_is_left_alone() {
    let now = Timestamp(200 * DAY);
    let conn = store(&[
        (now.0 - DAY, searched("one")),
        (now.0, History::HuntStarted),
    ]);

    let done = compact_release(&conn, ReleaseId(1), now).unwrap();

    assert_eq!(done, Compacted::default(), "nothing is old enough");
    assert_eq!(entries(&conn).len(), 2);
}

#[test]
fn only_releases_with_old_rows_are_offered() {
    let now = Timestamp(200 * DAY);
    let conn = store(&[
        (now.0 - 150 * DAY, searched("old")),
        (now.0, History::HuntStarted),
    ]);

    let ids = releases_with_old_entries(&conn, now, 10).unwrap();
    assert_eq!(ids, [ReleaseId(1)]);

    // Once compacted the summary is at the old instant, so the release is still offered; the pass is idempotent.
    compact_release(&conn, ReleaseId(1), now).unwrap();
    assert_eq!(
        releases_with_old_entries(&conn, now, 10).unwrap(),
        [ReleaseId(1)]
    );
}
