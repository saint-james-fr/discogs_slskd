//! Polls slskd for transfer state changes and sends observations through `handle` (M3-U3). Never writes SQL.

use std::collections::{HashMap, HashSet};
use std::sync::PoisonError;
use std::time::Duration;

use domain::{FailureReason, Input, PeerName, Timestamp, TransferId, TransferState, moves_on_at};
use futures_util::future::join_all;

use crate::App;
use crate::jobs::Origin;
use crate::jobs::queue::pending_request_transfers;
use crate::release::store::{ActiveTransferRow, list_active_transfers};
use crate::settings::read_settings;
use crate::slskd::{Slskd, SlskdError};
use crate::store::StoreError;
use tracing::warn;

/// How often the app build polls slskd for transfer progress (matches M3-U6 bench assumption).
pub const POLL_INTERVAL: Duration = Duration::from_secs(3);

/// A download still "Requested" this long never reached the peer. slskd normally moves a request to queued or
/// in-progress within seconds; staying requested is a stuck queue, and the next source is a better use of the wait
/// than watching it.
const REQUEST_GIVE_UP: Duration = Duration::from_secs(90);

/// Consecutive ticks where slskd has no record of an active transfer before it is failed over. slskd forgets every
/// batch when it restarts, and the app's store still lists the transfer until something says otherwise. The grace
/// keeps a request job that has not been claimed yet from looking lost.
const MISSING_POLLS_BEFORE_LOST: u8 = 3;
const MISSING_GRACE: Duration = Duration::from_secs(15);

/// Transfer polls are independent HTTP reads. Awaiting them one at a time made a tick with hundreds of transfers
/// take seconds; sixteen in flight keeps a tick close to its slowest request without flooding slskd.
const POLL_CONCURRENCY: usize = 16;

/// A transfer is one id on one peer: failover reuses the id, so the peer is part of what the monitor remembers.
type TransferKey = (TransferId, PeerName);

/// What the monitor needs to remember between ticks (it has no store of its own). The app owns the lock.
#[derive(Debug, Default)]
pub(crate) struct MonitorMemory {
    /// When this request was first seen, for the states that carry no time of their own.
    requested_since: HashMap<TransferKey, Timestamp>,
    /// Consecutive polls where slskd denied knowing the transfer.
    missing: HashMap<TransferKey, u8>,
}

impl MonitorMemory {
    fn seen_at(&mut self, key: &TransferKey, now: Timestamp) -> Timestamp {
        *self.requested_since.entry(key.clone()).or_insert(now)
    }

    fn note_missing(&mut self, key: &TransferKey) -> u8 {
        let misses = self.missing.entry(key.clone()).or_insert(0);
        *misses = misses.saturating_add(1);
        *misses
    }

    fn clear_missing(&mut self, key: &TransferKey) {
        self.missing.remove(key);
    }

    /// A transfer given up on is forgotten whole: its failover may reuse the id on the same peer, and that request
    /// must get its own patience rather than inherit the one just spent.
    fn forget(&mut self, key: &TransferKey) {
        self.requested_since.remove(key);
        self.missing.remove(key);
    }

    fn retain(&mut self, active: &HashSet<TransferKey>) {
        self.requested_since.retain(|key, _| active.contains(key));
        self.missing.retain(|key, _| active.contains(key));
    }
}

/// How many releases the monitor touched on one tick.
///
/// Row 9.2: a transfer that has waited past the peer-queue limit is given up here rather than polled forever. The
/// deadline is the same `moves_on_at` the Transfers page counts down to, so what the user is shown and what the app
/// does cannot disagree.
pub async fn tick<S: Slskd>(app: &App, slskd: &S, origin: Origin) -> Result<usize, StoreError> {
    let actives = app.read(list_active_transfers).await?;
    if actives.is_empty() {
        return Ok(0);
    }
    // Row 6.1's speed: the byte counts the transfers already carry are sampled here, so the page can measure a rate
    // from two observations instead of keeping a clock of its own.
    let samples: Vec<(String, u64)> = actives
        .iter()
        .filter_map(|row| match row.state {
            TransferState::InProgress { bytes } => Some((row.id.0.clone(), bytes)),
            // Listed so a new state has to say whether it carries bytes worth sampling.
            TransferState::Requested
            | TransferState::QueuedAtPeer { .. }
            | TransferState::Completed
            | TransferState::Failed(_) => None,
        })
        .collect();
    // A transfer requested by a job that has not run yet is not "missing": the request is still queued behind
    // a burst or a slow enqueue, and failing it over would skip the source the user picked.
    let awaiting_request = app.read(pending_request_transfers).await?;
    let wait_ms = app
        .read(read_settings)
        .await?
        .preferences
        .queue_wait_minutes;
    let wait_ms = u64::from(wait_ms).saturating_mul(60_000);
    let now = app.clock().now();
    let mut updates = 0;
    let mut active: HashSet<TransferKey> = HashSet::new();
    // The rows that still need slskd's answer, in the order they will be applied. Timeouts are settled first
    // because they cost a cancel call; every other row is one independent poll.
    let mut polls: Vec<(&ActiveTransferRow, TransferKey, bool, Timestamp)> = Vec::new();
    for row in &actives {
        let key: TransferKey = (row.id.clone(), row.peer.clone());
        active.insert(key.clone());
        let seen = memory(app).seen_at(&key, now);
        // A request that never becomes a queue place is stuck; fail over rather than wait on it. A request job
        // that is still queued or running owns the wait: before it runs, slskd cannot know the transfer at all.
        let awaiting = awaiting_request.contains(&key);
        if matches!(row.state, TransferState::Requested)
            && !awaiting
            && now >= seen.plus(REQUEST_GIVE_UP)
        {
            if give_up(app, slskd, row, FailureReason::QueueTimeout, origin).await {
                updates += 1;
            }
            memory(app).forget(&key);
            continue;
        }
        // Past the queue limit: stop the transfer at the peer and record it as a timeout, so the track fails over
        // through the same path slskd's own `TimedOut` takes.
        if let TransferState::QueuedAtPeer { since } = row.state
            && now >= moves_on_at(since, wait_ms)
        {
            if give_up(app, slskd, row, FailureReason::QueueTimeout, origin).await {
                updates += 1;
            }
            memory(app).forget(&key);
            continue;
        }
        polls.push((row, key, awaiting, seen));
    }
    // Waves of at most `POLL_CONCURRENCY`, each wave overlapped and joined in order. No closure over the rows:
    // a `Map` iterator whose future borrows its item is not general enough over the lifetime once the monitor's
    // own future is boxed and spawned (the daemon does that).
    let mut answers: Vec<Result<Option<TransferState>, SlskdError>> =
        Vec::with_capacity(polls.len());
    for wave in polls.chunks(POLL_CONCURRENCY) {
        let mut futures = Vec::with_capacity(wave.len());
        for poll in wave {
            futures.push(poll_one(slskd, poll.0));
        }
        answers.extend(join_all(futures).await);
    }
    for ((row, key, awaiting, seen), answer) in polls.into_iter().zip(answers) {
        match answer {
            Ok(Some(state)) => {
                memory(app).clear_missing(&key);
                // slskd's "queued" carries no clock; keep the start the store already holds so a poll is not read as
                // a change on every tick.
                let state = match (state, &row.state) {
                    (TransferState::QueuedAtPeer { .. }, TransferState::QueuedAtPeer { since }) => {
                        TransferState::QueuedAtPeer { since: *since }
                    }
                    (other, _) => other,
                };
                if state == row.state {
                    continue;
                }
                let transfer = row.id.clone();
                match app
                    .handle(
                        row.release_id,
                        Input::TransferObserved {
                            transfer: transfer.clone(),
                            state,
                        },
                        origin,
                    )
                    .await
                {
                    Ok(()) => updates += 1,
                    Err(error) => {
                        warn!(%error, transfer = %transfer.0, "transfer observation rejected");
                    }
                }
            }
            // slskd does not know this transfer. After a restart of either side that is permanent, and the store
            // would otherwise show "Requesting" forever; a few ticks of grace cover a batch being written.
            Ok(None) if awaiting => {
                // slskd has not been asked yet. The grace exists for a batch being written, not for a request job
                // that has not been claimed.
                memory(app).clear_missing(&key);
            }
            Ok(None) => {
                let misses = memory(app).note_missing(&key);
                if now >= seen.plus(MISSING_GRACE) && misses >= MISSING_POLLS_BEFORE_LOST {
                    if give_up(app, slskd, row, FailureReason::TransferLost, origin).await {
                        updates += 1;
                    }
                    memory(app).forget(&key);
                }
            }
            Err(error) => {
                warn!(%error, transfer = %row.id.0, "slskd transfer poll failed");
            }
        }
    }
    memory(app).retain(&active);
    if !samples.is_empty() {
        let at = now;
        app.writer()
            .call(move |conn| {
                for (transfer, bytes) in &samples {
                    if let Err(error) = crate::transfer::speed::sample(conn, transfer, at, *bytes) {
                        warn!(%error, transfer, "could not record a transfer sample");
                    }
                }
            })
            .await?;
    }
    Ok(updates)
}

/// One poll, named rather than an inline `async` block: a closure returning a future that borrows its argument is
/// not general enough over the lifetime when the monitor's own future is boxed (the daemon does).
async fn poll_one<S: Slskd>(
    slskd: &S,
    row: &ActiveTransferRow,
) -> Result<Option<TransferState>, SlskdError> {
    slskd.poll_transfer(&row.id).await
}

/// Stops the transfer at slskd and records why, which makes the track fail over to the next source. Returns whether
/// the observation was accepted.
async fn give_up<S: Slskd>(
    app: &App,
    slskd: &S,
    row: &ActiveTransferRow,
    reason: FailureReason,
    origin: Origin,
) -> bool {
    let transfer = row.id.clone();
    if let Err(error) = slskd.cancel_transfer(&row.id).await {
        warn!(%error, transfer = %transfer.0, "could not give up a transfer");
    }
    match app
        .handle(
            row.release_id,
            Input::TransferObserved {
                transfer: row.id.clone(),
                state: TransferState::Failed(reason),
            },
            origin,
        )
        .await
    {
        Ok(()) => true,
        Err(error) => {
            warn!(%error, transfer = %transfer.0, "transfer give-up rejected");
            false
        }
    }
}

/// The app's monitor memory, locked just long enough for one read or write: never across an await.
fn memory(app: &App) -> std::sync::MutexGuard<'_, MonitorMemory> {
    app.transfer_memory()
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
}
