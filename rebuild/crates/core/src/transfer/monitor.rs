//! Polls slskd for transfer state changes and sends observations through `handle` (M3-U3). Never writes SQL.

use std::time::Duration;

use domain::Input;

use crate::App;
use crate::jobs::Origin;
use crate::release::store::list_active_transfers;
use crate::slskd::Slskd;
use crate::store::StoreError;
use tracing::warn;

/// How often the app build polls slskd for transfer progress (matches M3-U6 bench assumption).
pub const POLL_INTERVAL: Duration = Duration::from_secs(3);

/// How many releases the monitor touched on one tick.
pub async fn tick<S: Slskd>(app: &App, slskd: &S, origin: Origin) -> Result<usize, StoreError> {
    let actives = app.read(list_active_transfers).await?;
    let mut updates = 0;
    for row in actives {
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
    Ok(updates)
}
