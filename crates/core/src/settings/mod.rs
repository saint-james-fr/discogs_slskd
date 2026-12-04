//! Typed settings in the `settings` table, read at use time so a change applies without a restart; secrets in
//! the keychain. The onboarding commands live here.

pub mod auto_scope;
mod soulseek;
pub(crate) mod store;

use std::path::PathBuf;

use domain::search::TierOrder;
use domain::{JobPayload, QualityTier, Schedule};

pub(crate) use self::store::{
    Change, onboarding_done_change, read_ranking, read_schedule, read_settings,
    soulseek_username_change,
};
use self::store::{FollowUp, discogs_change, folder_changes, preference_changes, schedule_change};

/// The saved automation window, for the testkit and the settings page.
pub fn stored_schedule(conn: &rusqlite::Connection) -> Result<Schedule, StoreError> {
    read_schedule(conn)
}

/// Writes settings rows outside a command's own save (the legacy import adopts the old account through this).
pub(crate) fn write_changes(
    conn: &mut rusqlite::Connection,
    changes: &[Change],
) -> Result<(), StoreError> {
    store::write(conn, changes, None).map(drop)
}

/// The folder paths the legacy import read from the old `.env`, written only where this app has none: a folder the
/// user already set here must not be replaced by an older one, the same rule the secrets follow.
pub(crate) fn write_folders(
    conn: &mut rusqlite::Connection,
    folders: &[(&'static str, String)],
) -> Result<(), StoreError> {
    if folders.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut statement = tx.prepare_cached(
            "INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT (key) DO NOTHING",
        )?;
        for (key, value) in folders {
            statement.execute((key, value))?;
        }
    }
    tx.commit()?;
    Ok(())
}

/// The current settings, for a caller outside core that needs them per command (the app's auto page).
pub fn current_settings(conn: &rusqlite::Connection) -> Result<Settings, StoreError> {
    read_settings(conn)
}
use crate::app::App;
use crate::collection::{Discogs, DiscogsError, DiscogsToken, Fetches};
use crate::jobs::Origin;
use crate::secrets::{SecretError, SecretKey};
use crate::slskd::SlskdError;
use crate::store::StoreError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DiskSpace {
    pub enabled: bool,
    pub min_free_gb: u32,
}

impl Default for DiskSpace {
    fn default() -> Self {
        Self {
            enabled: true,
            min_free_gb: 50,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    /// Saved together, so either all three are known or none is.
    pub folders: Option<Folders>,
    pub disk_space: DiskSpace,
    pub discogs_username: Option<String>,
    /// The account the bundled slskd signs in with; its password is in the keychain.
    pub soulseek_username: Option<String>,
    pub engine: EngineMode,
    pub onboarding_done: bool,
    pub preferences: Preferences,
    /// The auto stages' library filter, as saved JSON. `None` is the whole collection (story 7.2).
    pub auto_scope: Option<String>,
}

/// Which slskd the app uses: the one it bundles and runs, or the user's own (URL and API key, health only).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum EngineMode {
    #[default]
    Bundled,
    External {
        url: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Folders {
    pub downloads: PathBuf,
    pub incomplete: PathBuf,
    pub library: PathBuf,
}

impl Folders {
    /// A relative path would resolve against wherever the app was started from, not where the user means.
    pub fn check(&self) -> Result<(), SettingsError> {
        for (folder, path) in [
            (Folder::Downloads, &self.downloads),
            (Folder::Incomplete, &self.incomplete),
            (Folder::Library, &self.library),
        ] {
            if !path.is_absolute() || path.to_str().is_none() {
                return Err(SettingsError::FolderNotAbsolute(folder));
            }
        }
        Ok(())
    }
}

/// Defaults are what a first install wants: no floor, the usual tier order, nothing automatic.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Preferences {
    pub quality_floor: Option<QualityTier>,
    /// Row 9.2: how long a transfer may wait in a peer's queue before the track moves to the next source. Today's
    /// `transfer_queue_wait_minutes`, defaulting to what the countdown always assumed.
    pub queue_wait_minutes: u32,
    /// Best first: how candidates of different tiers rank, and what "at or above the floor" means.
    pub tier_order: TierOrder,
    pub auto_search: bool,
    pub auto_transfer: bool,
    /// The auto scope covers the wantlist too. A scope change rather than a filter: it widens which releases the
    /// stages see, and the stored filter never carries it (story 7.2, today's `includeWantlist`).
    pub auto_include_wantlist: bool,
}

impl Default for Preferences {
    /// Must agree with what the store reads for a database that has never saved preferences: a queue wait of zero
    /// would mean "give up immediately", which is not what a first install wants and not what the countdown shows.
    fn default() -> Self {
        Self {
            quality_floor: None,
            queue_wait_minutes: 5,
            tier_order: TierOrder::DEFAULT,
            auto_search: false,
            auto_transfer: false,
            auto_include_wantlist: false,
        }
    }
}

/// What the UI may know: settings, and whether each secret is set. Never a secret's value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SettingsView {
    pub settings: Settings,
    pub discogs_connected: bool,
    pub soulseek_password_set: bool,
    pub external_key_set: bool,
}

impl SettingsView {
    /// The Soulseek step is done: an account for the bundled slskd, or the user's own slskd with its key.
    pub const fn soulseek_ready(&self) -> bool {
        match self.settings.engine {
            EngineMode::Bundled => {
                self.settings.soulseek_username.is_some() && self.soulseek_password_set
            }
            EngineMode::External { .. } => self.external_key_set,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Folder {
    Downloads,
    Incomplete,
    Library,
}

#[derive(Debug, thiserror::Error)]
pub enum SettingsError {
    #[error("the {0:?} folder must be a full path")]
    FolderNotAbsolute(Folder),
    #[error("a Discogs token is required")]
    TokenRequired,
    #[error("Discogs refused this token")]
    TokenRejected,
    #[error("Discogs could not check the token: {0}")]
    DiscogsUnavailable(DiscogsError),
    #[error("onboarding needs the folders saved first")]
    FoldersMissing,
    #[error("onboarding needs Discogs connected first")]
    DiscogsMissing,
    #[error("onboarding needs a Soulseek account, or your own slskd, first")]
    SoulseekMissing,
    #[error("a Soulseek username is required")]
    UsernameRequired,
    /// A dev run exports the deployed account; typing it into the dev app must not sign the deployed stack out.
    #[error("this is the deployed Soulseek account; use another account in dev")]
    DevLiveAccount,
    #[error("a Soulseek password is required")]
    PasswordRequired,
    /// Saving another account signs the running one out; the user confirms first.
    #[error(
        "this install signs in to Soulseek as {current}. Saving another account signs that one out; confirm to \
         replace it"
    )]
    AccountSwapNeedsConfirm { current: String },
    #[error("the slskd address must be a full http:// or https:// URL")]
    EngineUrlInvalid,
    #[error("an slskd API key is required")]
    EngineKeyRequired,
    #[error("slskd refused this API key")]
    EngineKeyRejected,
    #[error("slskd could not be reached: {0}")]
    EngineUnavailable(SlskdError),
    #[error(transparent)]
    Secret(#[from] SecretError),
    #[error(transparent)]
    Store(#[from] StoreError),
}

impl App {
    pub async fn settings(&self) -> Result<SettingsView, SettingsError> {
        let settings = self.read(read_settings).await?;
        let discogs_connected =
            settings.discogs_username.is_some() && self.discogs_token().await?.is_some();
        let (soulseek_password_set, external_key_set) = self
            .with_secrets(|secrets| {
                Ok((
                    secrets.get(SecretKey::SoulseekPassword)?.is_some(),
                    secrets.get(SecretKey::ExternalSlskdKey)?.is_some(),
                ))
            })
            .await?;
        Ok(SettingsView {
            settings,
            discogs_connected,
            soulseek_password_set,
            external_key_set,
        })
    }

    /// Stores the folders. Creating missing ones is the caller's job (after `Folders::check`): core does no
    /// filesystem I/O. The bundled slskd restarts with them.
    pub async fn save_folders(&self, folders: Folders) -> Result<SettingsView, SettingsError> {
        folders.check()?;
        self.write_settings(folder_changes(&folders).into()).await?;
        self.engine_settings_changed();
        self.settings().await
    }

    /// Checks the token against Discogs before keeping it, so a typo fails here rather than at the first sync.
    pub async fn connect_discogs(
        &self,
        discogs: &impl Discogs,
        token: &str,
    ) -> Result<SettingsView, SettingsError> {
        let token = token.trim();
        if token.is_empty() {
            return Err(SettingsError::TokenRequired);
        }
        let username = match discogs.identity(&DiscogsToken::new(token)).await {
            Ok(username) => username,
            Err(DiscogsError::Unauthorized) => return Err(SettingsError::TokenRejected),
            Err(error) => return Err(SettingsError::DiscogsUnavailable(error)),
        };
        let secret = token.to_owned();
        self.with_secrets(move |secrets| secrets.set(SecretKey::DiscogsToken, &secret))
            .await?;
        self.write_settings(discogs_change(Some(&username)).into())
            .await?;
        self.settings().await
    }

    /// Forgets the token and the account. Releases stay; Discogs jobs fail until Discogs is connected again.
    pub async fn disconnect_discogs(&self) -> Result<SettingsView, SettingsError> {
        self.with_secrets(|secrets| secrets.delete(SecretKey::DiscogsToken))
            .await?;
        self.write_settings(discogs_change(None).into()).await?;
        self.settings().await
    }

    /// Saves the auto stages' library filter (story 7.2). A change applies to the next pass, with no restart.
    pub async fn save_auto_scope(
        &self,
        scope: auto_scope::AutoScope,
    ) -> Result<SettingsView, SettingsError> {
        self.write_settings(auto_scope::scope_changes(&scope))
            .await?;
        // A widened or narrowed scope changes what a pass would start, so the runner should look again.
        self.announcer().enqueued();
        self.settings().await
    }

    /// Saves the automation window (S11). A change applies at the next claim, with no restart.
    pub async fn save_schedule(&self, schedule: Schedule) -> Result<SettingsView, SettingsError> {
        self.write_settings(vec![schedule_change(schedule)]).await?;
        // Queued non-user work may now be blocked or unblocked: wake the runner so it claims or sleeps.
        self.announcer().enqueued();
        self.settings().await
    }

    /// "Sync now". A full sync also refetches every tracklist.
    pub async fn sync_discogs(&self, full: bool) -> Result<SettingsView, SettingsError> {
        let view = self.settings().await?;
        if !view.discogs_connected {
            return Err(SettingsError::DiscogsMissing);
        }
        self.enqueue_with(Vec::new(), JobPayload::DiscogsSync { full }, Origin::User)
            .await?;
        Ok(view)
    }

    /// At every launch once onboarding is done: an incremental sync in the background, so new Discogs
    /// additions show up without the user asking (3.1), and the tracklists that never arrived.
    pub async fn on_launch(&self) -> Result<(), SettingsError> {
        let view = self.settings().await?;
        if view.settings.onboarding_done && view.discogs_connected {
            self.enqueue_with(
                Vec::new(),
                JobPayload::DiscogsSync { full: false },
                Origin::Background,
            )
            .await?;
            self.queue_fetches(Fetches::Missing, Origin::Background)
                .await?;
        }
        // S6: old timelines shrink once per launch. It is idempotent and bounded, so a crash mid-pass costs nothing.
        self.compact_timelines().await?;
        Ok(())
    }

    /// Compacts the timelines that have rows past their detail window (S6). Returns how many rows were replaced.
    pub async fn compact_timelines(&self) -> Result<u32, SettingsError> {
        let now = self.clock().now();
        let ids = self
            .read(move |conn| crate::release::releases_with_old_entries(conn, now, 200))
            .await?;
        let mut removed = 0_u32;
        for id in ids {
            let done = self
                .writer()
                .call(move |conn| crate::release::compact_release(conn, id, now))
                .await
                .map_err(StoreError::from)??;
            removed = removed.saturating_add(done.removed);
        }
        Ok(removed)
    }

    /// A new floor or tier order re-ranks every release's candidates, so it is announced.
    pub async fn save_preferences(
        &self,
        preferences: Preferences,
    ) -> Result<SettingsView, SettingsError> {
        let before = self.read(read_ranking).await?;
        self.write_settings(preference_changes(preferences).into())
            .await?;
        if before.floor != preferences.quality_floor || before.tier_order != preferences.tier_order
        {
            self.announcer().ranking_changed();
        }
        self.settings().await
    }

    /// Ends onboarding once the folders, Discogs and Soulseek are set, and starts the first full sync (1.6).
    pub async fn finish_onboarding(&self) -> Result<SettingsView, SettingsError> {
        let view = self.settings().await?;
        if view.settings.folders.is_none() {
            return Err(SettingsError::FoldersMissing);
        }
        if !view.discogs_connected {
            return Err(SettingsError::DiscogsMissing);
        }
        if !view.soulseek_ready() {
            return Err(SettingsError::SoulseekMissing);
        }
        self.enqueue_with(
            vec![onboarding_done_change()],
            JobPayload::DiscogsSync { full: true },
            Origin::Background,
        )
        .await?;
        self.settings().await
    }

    async fn write_settings(&self, changes: Vec<Change>) -> Result<(), StoreError> {
        self.writer()
            .call(move |conn| store::write(conn, &changes, None))
            .await?
            .map(drop)?;
        // Every settings write goes through here, so one notice covers folders, preferences, the window, the scope
        // and the Discogs link: a second client rereads instead of showing what it had.
        self.announcer().settings_changed();
        Ok(())
    }

    async fn enqueue_with(
        &self,
        changes: Vec<Change>,
        job: JobPayload,
        origin: Origin,
    ) -> Result<(), StoreError> {
        let follow_up: FollowUp = (job, origin, self.clock().now());
        let enqueued = self
            .writer()
            .call(move |conn| store::write(conn, &changes, Some(&follow_up)))
            .await??;
        if enqueued {
            self.announcer().enqueued();
        }
        Ok(())
    }
}
