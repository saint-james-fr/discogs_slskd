//! The danger zone (story 14.5): stop everything the app is doing, in one click. Three steps in the order the
//! Electron app uses — clear the search queue, cancel the downloads, turn the automatic stages off — each of which
//! is also offered on its own.
//!
//! Nothing here deletes anything the user owns. A cleared hunt puts the release back to not hunted with its sources
//! kept; a cancelled download leaves the track missing; both are the same `decide` inputs the release page sends, so
//! the timeline, the peer memory and the job queue follow the same rules.

use domain::Input;
use rusqlite::Connection;

use crate::App;
use crate::jobs::Origin;
use crate::release::HandleError;
use crate::settings::{Preferences, SettingsError};
use crate::store::StoreError;

/// What a danger-zone action did, so the page can say it in the user's words instead of "done".
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Stopped {
    /// Releases whose hunt was cleared.
    pub hunts: u32,
    /// Releases whose transfers were cancelled.
    pub transfers: u32,
    /// Releases that refused or failed: their state was untouched.
    pub failures: Vec<String>,
    /// The automatic stages were turned off by this action.
    pub automation_off: bool,
}

impl Stopped {
    #[must_use]
    pub const fn nothing(&self) -> bool {
        self.hunts == 0 && self.transfers == 0 && !self.automation_off
    }
}

impl App {
    /// "Clear search queue": every release that is hunting stops hunting, and its queued searches are withdrawn.
    /// Sources already found are kept, so hunting it again costs no new search.
    pub async fn clear_hunts(&self) -> Result<Stopped, StoreError> {
        let ids = self.read(hunting_releases).await?;
        Ok(self.stop_hunts(ids).await)
    }

    /// "Cancel all downloads": every release with a transfer in flight has it cancelled on slskd and its tracks put
    /// back to missing.
    pub async fn cancel_all_transfers(&self) -> Result<Stopped, StoreError> {
        let ids = self.read(downloading_releases).await?;
        Ok(self.cancel_transfers_for(ids).await)
    }

    /// "Stop all automation": the automatic stages off, the search queue cleared, and the downloads cancelled when
    /// the user asked for that in the same step.
    pub async fn stop_automation(&self, cancel_downloads: bool) -> Result<Stopped, SettingsError> {
        let ids = self.read(hunting_releases).await?;
        let mut stopped = self.stop_hunts(ids).await;

        let current = self.read(crate::settings::current_settings).await?;
        let wanted = Preferences {
            auto_search: false,
            auto_transfer: false,
            ..current.preferences
        };
        if wanted != current.preferences {
            self.save_preferences(wanted).await?;
            stopped.automation_off = true;
        }

        if cancel_downloads {
            let ids = self.read(downloading_releases).await?;
            let cancelled = self.cancel_transfers_for(ids).await;
            stopped.transfers = stopped.transfers.saturating_add(cancelled.transfers);
            stopped.failures.extend(cancelled.failures);
        }
        Ok(stopped)
    }

    async fn stop_hunts(&self, ids: Vec<domain::ReleaseId>) -> Stopped {
        let mut stopped = Stopped::default();
        for id in ids {
            match self.handle(id, Input::StopHunt, Origin::User).await {
                Ok(()) => stopped.hunts = stopped.hunts.saturating_add(1),
                // Already not hunting: another pass cleared it first, which is the same outcome.
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(error @ HandleError::Store(_)) => {
                    stopped.failures.push(format!("release {}: {error}", id.0));
                }
            }
        }
        stopped
    }

    async fn cancel_transfers_for(&self, ids: Vec<domain::ReleaseId>) -> Stopped {
        let mut stopped = Stopped::default();
        for id in ids {
            match self.handle(id, Input::CancelTransfers, Origin::User).await {
                Ok(()) => stopped.transfers = stopped.transfers.saturating_add(1),
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(error @ HandleError::Store(_)) => {
                    stopped.failures.push(format!("release {}: {error}", id.0));
                }
            }
        }
        stopped
    }
}

/// Releases the app is hunting right now.
pub fn hunting_releases(conn: &Connection) -> Result<Vec<domain::ReleaseId>, StoreError> {
    let mut statement =
        conn.prepare_cached("SELECT id FROM releases WHERE hunt = 'hunting' ORDER BY id")?;
    let ids = statement
        .query_map([], |row| row.get(0).map(domain::ReleaseId))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

/// Releases with a transfer the user could still cancel. The rollup already counts them, so this reads the count
/// rather than joining the transfers table.
pub fn downloading_releases(conn: &Connection) -> Result<Vec<domain::ReleaseId>, StoreError> {
    let mut statement =
        conn.prepare_cached("SELECT id FROM releases WHERE active_transfer_count > 0 ORDER BY id")?;
    let ids = statement
        .query_map([], |row| row.get(0).map(domain::ReleaseId))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}
