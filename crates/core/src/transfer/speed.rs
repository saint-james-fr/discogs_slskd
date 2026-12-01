//! Transfer speed (row 6.1's remainder, M6-U10): a rate measured from the samples the monitor already produces.
//!
//! A rate needs two observations, so this keeps the last few minutes of `(transfer, at, bytes)` and reads the newest pair
//! per transfer. Deliberately not a moving average over the whole transfer: what the page answers is "how fast is it
//! going *now*", and a transfer's lifetime average is the wrong number for that — it hides a stall behind a fast start.
//!
//! A transfer with one sample has no rate yet, and says so rather than showing a confident zero.

use domain::Timestamp;
use rusqlite::Connection;

use crate::store::StoreError;

/// How far back samples are kept. Two minutes is enough for a stable reading at the monitor's poll interval, and short
/// enough that a transfer that has stalled reads as stalled rather than as slow.
pub const WINDOW_MS: i64 = 120_000;

/// One transfer's current speed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Speed {
    /// Bytes per second over the newest interval.
    pub bytes_per_second: u64,
    /// Bytes still to come, when the total is known.
    pub remaining: Option<u64>,
}

/// Records one observation and trims what has aged out. Called by the monitor on every poll, for every in-flight
/// transfer, so a page opened later has something to measure.
pub fn sample(
    conn: &Connection,
    transfer: &str,
    at: Timestamp,
    bytes: u64,
) -> Result<(), StoreError> {
    conn.prepare_cached(
        "INSERT INTO transfer_samples (transfer_id, at, bytes) VALUES (?1, ?2, ?3)",
    )?
    .execute((transfer, at.0, bytes.cast_signed()))?;
    let cutoff = at.0.saturating_sub(WINDOW_MS);
    conn.prepare_cached("DELETE FROM transfer_samples WHERE at < ?1")?
        .execute([cutoff])?;
    Ok(())
}

/// The speed of one transfer, from its newest two samples. `None` when there are fewer than two, or when they are the
/// same instant (which cannot yield a rate).
#[must_use]
pub fn speed_of(conn: &Connection, transfer: &str) -> Option<Speed> {
    let mut statement = conn
        .prepare_cached(
            "SELECT at, bytes FROM transfer_samples WHERE transfer_id = ?1 ORDER BY at DESC LIMIT 2",
        )
        .ok()?;
    let samples: Vec<(i64, i64)> = statement
        .query_map([transfer], |row| Ok((row.get(0)?, row.get(1)?)))
        .ok()?
        .filter_map(Result::ok)
        .collect();
    let [(newest_at, newest), (oldest_at, oldest)] = samples.as_slice() else {
        return None;
    };
    let elapsed_ms = newest_at - oldest_at;
    if elapsed_ms <= 0 || newest <= oldest {
        return None;
    }
    let delta = u64::try_from(newest - oldest).unwrap_or(u64::MAX);
    let per_second = delta.saturating_mul(1_000) / u64::try_from(elapsed_ms).unwrap_or(1);
    Some(Speed {
        bytes_per_second: per_second,
        remaining: None,
    })
}

/// The aggregate speed: the sum of every transfer that has a rate. A transfer still waiting for its second sample
/// contributes nothing rather than dragging the total down.
#[must_use]
pub fn total_speed(conn: &Connection) -> u64 {
    let Ok(mut statement) =
        conn.prepare_cached("SELECT DISTINCT transfer_id FROM transfer_samples")
    else {
        return 0;
    };
    let Ok(ids) = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map(|rows| rows.filter_map(Result::ok).collect::<Vec<_>>())
    else {
        return 0;
    };
    ids.iter()
        .filter_map(|id| speed_of(conn, id))
        .map(|speed| speed.bytes_per_second)
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open_in_memory;

    fn store() -> Connection {
        open_in_memory().expect("a store")
    }

    #[test]
    fn a_rate_is_the_newest_difference_over_its_interval() {
        let conn = store();
        // 1 MB after one second, 3 MB after two: 2 MB/s over the newest interval.
        sample(&conn, "t1", Timestamp(1_000), 1_000_000).expect("a sample");
        sample(&conn, "t1", Timestamp(2_000), 3_000_000).expect("a sample");

        let speed = speed_of(&conn, "t1").expect("a rate");

        assert_eq!(speed.bytes_per_second, 2_000_000);
    }

    #[test]
    fn one_sample_is_no_rate_yet() {
        let conn = store();
        sample(&conn, "t1", Timestamp(1_000), 1_000_000).expect("a sample");

        assert_eq!(
            speed_of(&conn, "t1"),
            None,
            "a rate needs two observations, and saying nothing beats saying zero"
        );
    }

    #[test]
    fn a_transfer_that_stopped_reads_as_zero_not_as_its_old_speed() {
        let conn = store();
        sample(&conn, "t1", Timestamp(1_000), 1_000_000).expect("a sample");
        sample(&conn, "t1", Timestamp(2_000), 3_000_000).expect("a sample");
        // Two more polls with no progress: the newest pair is flat.
        sample(&conn, "t1", Timestamp(3_000), 3_000_000).expect("a sample");
        sample(&conn, "t1", Timestamp(4_000), 3_000_000).expect("a sample");

        assert_eq!(
            speed_of(&conn, "t1"),
            None,
            "a stalled transfer has no rate; the page shows its progress, not a stale speed"
        );
    }

    #[test]
    fn old_samples_are_trimmed_so_a_stall_cannot_hide_behind_them() {
        let conn = store();
        sample(&conn, "t1", Timestamp(0), 0).expect("a sample");
        // Long after the window, so the first sample is dropped and only one is left.
        sample(&conn, "t1", Timestamp(WINDOW_MS + 1_000), 5_000_000).expect("a sample");

        let kept: i64 = conn
            .query_row("SELECT COUNT(*) FROM transfer_samples", [], |row| {
                row.get(0)
            })
            .expect("a count");
        assert_eq!(kept, 1, "the old sample is gone");
        assert_eq!(speed_of(&conn, "t1"), None, "so there is no rate to fake");
    }

    #[test]
    fn the_total_adds_up_the_transfers_that_have_a_rate() {
        let conn = store();
        for (transfer, first, second) in [("t1", 0, 1_000_000), ("t2", 0, 500_000)] {
            sample(&conn, transfer, Timestamp(1_000), first).expect("a sample");
            sample(&conn, transfer, Timestamp(2_000), second).expect("a sample");
        }
        // A third with one sample only: it must not drag the total down.
        sample(&conn, "t3", Timestamp(1_000), 9_999_999).expect("a sample");

        assert_eq!(total_speed(&conn), 1_500_000);
    }
}
