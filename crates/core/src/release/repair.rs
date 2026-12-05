//! Recomputes the rollup columns the list pages read from the rows they summarise. A repair, not a save: tracks,
//! sources, transfers and history are untouched, and only releases whose stored rollup disagrees are written.

use domain::ReleaseId;
use rusqlite::{Connection, TransactionBehavior};

use super::handle::Committed;
use crate::app::App;
use crate::store::StoreError;

/// What a repair rewrote. `statuses` counts the releases whose status changed, which is the part a user notices:
/// the counts behind a row are invisible, its label is not.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Repaired {
    pub releases: u32,
    pub statuses: u32,
}

/// Columns that must agree with the tracks, transfers and sources behind them, with the status those counts derive.
const COUNT_MISMATCH: &str = "track_count <> (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id)
    OR wanted_count <> (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id AND t.wanted = 1)
    OR filed_count <> (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id AND t.outcome = 'filed')
    OR wanted_missing_count <> (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id
        AND t.wanted = 1 AND t.outcome = 'missing')
    OR active_transfer_count <> (SELECT COUNT(*) FROM transfers x WHERE x.release_id = releases.id
        AND x.state IN ('requested', 'queued_at_peer', 'in_progress'))
    OR source_count <> (SELECT COUNT(*) FROM sources s WHERE s.release_id = releases.id)";

/// The status the counts derive, in the same order `Rollup::status` decides it.
const DERIVED_STATUS: &str = "CASE
    WHEN track_count = 0 THEN 'no_tracks'
    WHEN skipped_at IS NOT NULL THEN 'nothing_wanted'
    WHEN wanted_count = 0 THEN 'not_hunted'
    WHEN wanted_missing_count = 0 THEN 'complete'
    WHEN active_transfer_count > 0 THEN 'transferring'
    WHEN hunt = 'hunting' AND source_count > 0 THEN 'candidates_found'
    WHEN hunt = 'hunting' THEN 'hunting'
    ELSE 'not_hunted' END";

/// Every release whose stored rollup or status disagrees with the rows behind it.
pub(crate) fn mismatched_rollups(conn: &Connection) -> Result<Vec<ReleaseId>, StoreError> {
    let mut statement = conn.prepare_cached(&format!(
        "SELECT id FROM releases WHERE {COUNT_MISMATCH} OR status <> ({DERIVED_STATUS})"
    ))?;
    let ids = statement
        .query_map([], |row| row.get(0).map(ReleaseId))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

/// Rewrites the stored rollup and status of every release that disagrees, and returns those releases with how many
/// of them changed status. The caller owns the transaction: a half-repaired store would be worse than the drift.
fn repair_rollups(conn: &Connection) -> Result<(Vec<ReleaseId>, u32), StoreError> {
    let ids = mismatched_rollups(conn)?;
    if ids.is_empty() {
        return Ok((ids, 0));
    }
    conn.execute(
        &format!(
            "UPDATE releases SET
                track_count = (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id),
                wanted_count = (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id AND t.wanted = 1),
                filed_count = (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id
                    AND t.outcome = 'filed'),
                wanted_missing_count = (SELECT COUNT(*) FROM tracks t WHERE t.release_id = releases.id
                    AND t.wanted = 1 AND t.outcome = 'missing'),
                active_transfer_count = (SELECT COUNT(*) FROM transfers x WHERE x.release_id = releases.id
                    AND x.state IN ('requested', 'queued_at_peer', 'in_progress')),
                source_count = (SELECT COUNT(*) FROM sources s WHERE s.release_id = releases.id)
             WHERE {COUNT_MISMATCH}"
        ),
        [],
    )?;
    // Counted with the counts already in step, so it is exactly the rows the next statement relabels.
    let statuses: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM releases WHERE status <> ({DERIVED_STATUS})"),
        [],
        |row| row.get(0),
    )?;
    conn.execute(
        &format!(
            "UPDATE releases SET status = ({DERIVED_STATUS}) WHERE status <> ({DERIVED_STATUS})"
        ),
        [],
    )?;
    Ok((ids, u32::try_from(statuses).unwrap_or(u32::MAX)))
}

impl App {
    /// Recomputes the rollups the library list reads. The repair is derived data only, so it is safe to run at any
    /// time; it announces each release it changed once the transaction committed.
    pub async fn repair_rollups(&self) -> Result<Repaired, StoreError> {
        let announcer = self.announcer();
        self.writer()
            .call(move |conn| {
                let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
                let (repaired, statuses) = repair_rollups(&tx)?;
                tx.commit()?;
                for release in &repaired {
                    announcer.committed(Committed {
                        release: *release,
                        changed: true,
                        enqueued: false,
                        library_disk: false,
                    });
                }
                Ok(Repaired {
                    releases: u32::try_from(repaired.len()).unwrap_or(u32::MAX),
                    statuses,
                })
            })
            .await
            .map_err(StoreError::from)?
    }
}
