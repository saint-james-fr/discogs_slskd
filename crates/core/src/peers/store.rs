//! `SQLite` backing for offline skips and non-sharer refusals.

use std::collections::{HashMap, HashSet};

use domain::{PeerFilters, PeerName, PeerSignal, Timestamp};
use rusqlite::{Connection, OptionalExtension, named_params};

use crate::peers::MAX_SKIP_ACCRUE_MS;
use crate::store::StoreError;

const PEER_CLOCK: &str = "peer_skip_clock_last_at";

pub(crate) fn store_now(conn: &Connection) -> Result<Timestamp, StoreError> {
    let value: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [PEER_CLOCK],
            |row| row.get(0),
        )
        .optional()
        .map_err(StoreError::from)?;
    match value.and_then(|value| value.parse::<i64>().ok()) {
        Some(at) => Ok(Timestamp(at)),
        None => Ok(Timestamp(0)),
    }
}

pub(crate) fn accrue_skips(conn: &Connection, now: Timestamp) -> Result<(), StoreError> {
    let stored: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = ?1",
            [PEER_CLOCK],
            |row| row.get(0),
        )
        .optional()
        .map_err(StoreError::from)?;
    let Some(stored) = stored else {
        conn.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            (PEER_CLOCK, now.0.to_string()),
        )?;
        return Ok(());
    };
    let last = stored
        .parse::<i64>()
        .map(Timestamp)
        .map_err(|_| StoreError::Corrupt {
            column: PEER_CLOCK,
            value: stored,
        })?;
    let mut at = last.0;
    while now.0 > at {
        let step = (now.0 - at).min(MAX_SKIP_ACCRUE_MS.cast_signed());
        if step == 0 {
            break;
        }
        conn.execute(
            "UPDATE peer_offline_skips SET accrued_ms = accrued_ms + ?1",
            [step],
        )?;
        conn.execute(
            "DELETE FROM peer_offline_skips WHERE accrued_ms >= window_ms",
            [],
        )?;
        at += step;
    }
    conn.execute(
        "UPDATE settings SET value = ?1 WHERE key = ?2",
        (now.0.to_string(), PEER_CLOCK),
    )?;
    Ok(())
}

pub(crate) fn read_peer_filters(
    conn: &Connection,
    now: Timestamp,
) -> Result<PeerFilters, StoreError> {
    let mut offline_skipped = HashSet::new();
    let mut statement =
        conn.prepare_cached("SELECT peer FROM peer_offline_skips WHERE accrued_ms < window_ms")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        offline_skipped.insert(PeerName(row.get(0)?));
    }

    let mut non_sharer = HashSet::new();
    let mut statement = conn.prepare_cached("SELECT peer FROM peer_non_sharer WHERE until > ?1")?;
    let mut rows = statement.query([now.0])?;
    while let Some(row) = rows.next()? {
        non_sharer.insert(PeerName(row.get(0)?));
    }

    // S7: a peer's record of letting a queue expire, which ranks it below a clean one at the same tier.
    let mut queue_burns = HashMap::new();
    let mut statement =
        conn.prepare_cached("SELECT peer, burns FROM peer_queue_expiries WHERE burns > 0")?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        queue_burns.insert(
            PeerName(row.get(0)?),
            u32::try_from(row.get::<_, i64>(1)?).unwrap_or(u32::MAX),
        );
    }

    Ok(PeerFilters {
        offline_skipped,
        non_sharer,
        queue_burns,
    })
}

pub(crate) fn apply_signals(
    conn: &Connection,
    now: Timestamp,
    signals: &[PeerSignal],
) -> Result<(), StoreError> {
    for signal in signals {
        match signal {
            PeerSignal::OfflineSkip { peer, window_ms } => {
                conn.execute(
                    "INSERT INTO peer_offline_skips (peer, accrued_ms, window_ms)
                     VALUES (:peer, 0, :window)
                     ON CONFLICT(peer) DO UPDATE SET accrued_ms = 0, window_ms = excluded.window_ms",
                    named_params! {
                        ":peer": peer.0,
                        ":window": window_ms.cast_signed(),
                    },
                )?;
            }
            PeerSignal::QueueExpired { peer } => {
                conn.execute(
                    "INSERT INTO peer_queue_expiries (peer, burns) VALUES (:peer, 1)
                     ON CONFLICT(peer) DO UPDATE SET burns = burns + 1",
                    named_params! { ":peer": peer.0 },
                )?;
            }
            PeerSignal::NonSharerRefusal { peer, until } => {
                conn.execute(
                    "INSERT INTO peer_non_sharer (peer, until) VALUES (:peer, :until)
                     ON CONFLICT(peer) DO UPDATE SET until = excluded.until",
                    named_params! {
                        ":peer": peer.0,
                        ":until": until.0,
                    },
                )?;
            }
        }
    }
    let _ = now;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::open_in_memory;
    use domain::PeerName;

    fn burns_of(conn: &Connection, peer: &str) -> u32 {
        conn.query_row(
            "SELECT burns FROM peer_queue_expiries WHERE peer = ?1",
            [peer],
            |row| row.get::<_, i64>(0),
        )
        .map_or(0, |burns| u32::try_from(burns).unwrap_or(u32::MAX))
    }

    #[test]
    fn a_queue_expiry_is_counted_each_time() {
        let conn = open_in_memory().unwrap_or_else(|error| panic!("a store: {error}"));
        let peer = PeerName::from("burner");

        for expected in 1..=3 {
            apply_signals(
                &conn,
                Timestamp(0),
                &[PeerSignal::QueueExpired { peer: peer.clone() }],
            )
            .expect("the signal");
            assert_eq!(
                burns_of(&conn, "burner"),
                expected,
                "after {expected} signals"
            );
        }
    }

    #[test]
    fn the_record_is_read_into_the_filters_and_capped_at_three() {
        let conn = open_in_memory().unwrap_or_else(|error| panic!("a store: {error}"));
        let peer = PeerName::from("burner");
        for _ in 0..5 {
            apply_signals(
                &conn,
                Timestamp(0),
                &[PeerSignal::QueueExpired { peer: peer.clone() }],
            )
            .expect("the signal");
        }

        let filters = read_peer_filters(&conn, Timestamp(0)).expect("filters");
        assert_eq!(
            filters.queue_burns.get(&peer),
            Some(&5),
            "the count is kept whole"
        );
        assert_eq!(
            filters.reputation_tier(&peer),
            3,
            "but the tier stops at three, so a long record cannot sink a peer forever"
        );
        assert!(filters.has_history(&peer));
        assert_eq!(
            filters.reputation_tier(&PeerName::from("stranger")),
            0,
            "a peer with no record has no tier"
        );
    }

    #[test]
    fn a_burn_is_not_the_same_as_an_offline_skip_or_a_refusal() {
        let conn = open_in_memory().unwrap_or_else(|error| panic!("a store: {error}"));
        apply_signals(
            &conn,
            Timestamp(0),
            &[
                PeerSignal::OfflineSkip {
                    peer: PeerName::from("offline"),
                    window_ms: 60_000,
                },
                PeerSignal::NonSharerRefusal {
                    peer: PeerName::from("refuser"),
                    until: Timestamp(60_000),
                },
            ],
        )
        .expect("the signals");

        let filters = read_peer_filters(&conn, Timestamp(1)).expect("filters");
        assert!(filters.offline_skipped.contains(&PeerName::from("offline")));
        assert!(filters.non_sharer.contains(&PeerName::from("refuser")));
        assert!(
            filters.queue_burns.is_empty(),
            "neither of those is a burned queue"
        );
    }
}
