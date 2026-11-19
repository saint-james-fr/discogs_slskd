//! Polls slskd for transfer state changes and sends observations through `handle` (M3-U3). Never writes SQL.

use std::time::Duration;

use domain::{FailureReason, Input, TransferState, moves_on_at};

use crate::App;
use crate::jobs::Origin;
use crate::release::store::list_active_transfers;
use crate::settings::read_settings;
use crate::slskd::Slskd;
use crate::store::StoreError;
use tracing::warn;

/// How often the app build polls slskd for transfer progress (matches M3-U6 bench assumption).
pub const POLL_INTERVAL: Duration = Duration::from_secs(3);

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
    let wait_ms = app
        .read(read_settings)
        .await?
        .preferences
        .queue_wait_minutes;
    let wait_ms = u64::from(wait_ms).saturating_mul(60_000);
    let now = app.clock().now();
    let mut updates = 0;
    for row in actives {
        // Past the queue limit: stop the transfer at the peer and record it as a timeout, so the track fails over
        // through the same path slskd's own `TimedOut` takes.
        if let TransferState::QueuedAtPeer { since } = row.state
            && now >= moves_on_at(since, wait_ms)
        {
            let transfer = row.id.clone();
            if let Err(error) = slskd.cancel_transfer(&row.id).await {
                warn!(%error, transfer = %transfer.0, "could not give up a transfer past its queue wait");
            }
            match app
                .handle(
                    row.release_id,
                    Input::TransferObserved {
                        transfer: row.id,
                        state: TransferState::Failed(FailureReason::QueueTimeout),
                    },
                    origin,
                )
                .await
            {
                Ok(()) => updates += 1,
                Err(error) => {
                    warn!(%error, transfer = %transfer.0, "queue-timeout observation rejected");
                }
            }
            continue;
        }
        let state = match slskd.poll_transfer(&row.id).await {
            Ok(Some(state)) => state,
            Ok(None) => continue,
            Err(error) => {
                warn!(%error, transfer = %row.id.0, "slskd transfer poll failed");
                continue;
            }
        };
        if state == row.state {
            continue;
        }
        let transfer = row.id.clone();
        match app
            .handle(
                row.release_id,
                Input::TransferObserved {
                    transfer: row.id,
                    state,
                },
                origin,
            )
            .await
        {
            Ok(()) => updates += 1,
            Err(error) => warn!(%error, transfer = %transfer.0, "transfer observation rejected"),
        }
    }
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
