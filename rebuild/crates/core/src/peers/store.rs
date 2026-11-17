//! `SQLite` backing for offline skips and non-sharer refusals.

use std::collections::HashSet;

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

    Ok(PeerFilters {
        offline_skipped,
        non_sharer,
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
