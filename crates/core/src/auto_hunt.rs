//! The auto stages (P11, stories 7.1–7.4): a pass over the releases the auto scope covers, starting a hunt or a
//! download for the ones a stage may feed. Driven by a commit or a finish, never a timer: every decision is read
//! from the store, so a restart resumes and a settings change applies at once.

use domain::Input;
use domain::auto_plan::{Action, Facts, Paused, Plan, plan};

use crate::App;
use crate::jobs::Origin;
use crate::release::HandleError;
use crate::release::list::{ListQuery, active_downloading_release_count, auto_scoped};
use crate::settings::read_settings;
use crate::store::StoreError;

/// Auto will not start `DownloadBest` while this many releases (user and auto) already carry active transfers.
/// Without a ceiling, each 30s tick stacks another burst while earlier work is still `requested` (#68).
/// Transfer job slots are 4; eight leaves modest queue headroom without a stampede.
pub const AUTO_TRANSFER_IN_FLIGHT_CEILING: usize = 8;

/// The facts a pass cannot read from the store: the disk guard's verdict, and whether the configured folders can
/// be listed. The app supplies the real ones; tests and scratch supply fakes.
pub trait AutoFacts: Send + Sync + std::fmt::Debug {
    /// The disk guard measured enough free space (always true when the guard is off).
    fn disk_ok(&self) -> bool;
    /// Every configured folder root is listable.
    fn volumes_readable(&self) -> bool;
}

/// The auto scope: the collection, and the wantlist too when the user widened it. One function, so a pass and its
/// preview can never disagree about which releases they mean (story 7.2, today's `includeWantlist`).
fn auto_query(settings: &crate::settings::Settings) -> ListQuery {
    // The saved filter is the scope (story 7.2); an empty one is the whole collection.
    crate::settings::auto_scope::read_scope(settings).query(&settings.preferences)
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AutoPass {
    /// Releases a stage started work on.
    pub started: u32,
    /// The releases it acted on, in order.
    pub releases: Vec<domain::ReleaseId>,
    /// Why the pass started nothing.
    pub paused: Option<Paused>,
}

impl App {
    /// One auto pass under `facts`. Reads the stages and the scope, then hands each action to `handle` as
    /// `Origin::Auto`, so user work stays ahead of it and the schedule window applies.
    pub async fn auto_pass(&self, facts: &dyn AutoFacts) -> Result<AutoPass, StoreError> {
        let settings = self.read(read_settings).await?;
        let facts = Facts {
            search_on: settings.preferences.auto_search,
            transfer_on: settings.preferences.auto_transfer,
            // A volume that went away is the more specific reason, and it also fails the disk probe.
            blocked: if !facts.volumes_readable() {
                Some(Paused::VolumeOffline)
            } else if !facts.disk_ok() {
                Some(Paused::DiskFull)
            } else {
                None
            },
        };
        let query = auto_query(&settings);
        let (scoped, in_flight) = self
            .read(move |conn| {
                Ok((
                    auto_scoped(conn, &query)?,
                    active_downloading_release_count(conn)?,
                ))
            })
            .await?;
        let Plan { actions, paused } = plan(facts, &scoped);
        let mut downloads_left = AUTO_TRANSFER_IN_FLIGHT_CEILING.saturating_sub(in_flight);

        let mut pass = AutoPass {
            paused,
            ..AutoPass::default()
        };
        // `plan` emits every hunt before any download.
        for action in &actions {
            let Action::Hunt(release) = action else {
                continue;
            };
            match self
                .handle(*release, Input::HuntRelease, Origin::Auto)
                .await
            {
                Ok(()) => {
                    pass.started += 1;
                    pass.releases.push(*release);
                }
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(HandleError::Store(error)) => return Err(error),
            }
        }
        for action in &actions {
            let Action::DownloadBest(release) = action else {
                continue;
            };
            if downloads_left == 0 {
                break;
            }
            match self
                .handle(*release, Input::AutoDownloadBest, Origin::Auto)
                .await
            {
                Ok(()) => {
                    pass.started += 1;
                    pass.releases.push(*release);
                    downloads_left -= 1;
                }
                Err(HandleError::Rejected(_) | HandleError::UnknownRelease(_)) => {}
                Err(HandleError::Store(error)) => return Err(error),
            }
        }
        Ok(pass)
    }
}

/// What a pass would start now, and why it would start nothing. Pure planning applied to the store's rows, so the
/// page can say "2 hunts, 1 download" without starting either.
///
/// `auto_pass` may start fewer downloads than listed here when
/// [`AUTO_TRANSFER_IN_FLIGHT_CEILING`] is already full, or when the release's only sources are rejected by a
/// failure or its tracks are waiting on their retry ladder, which automation leaves alone; hunts are not capped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoPreview {
    pub hunts: Vec<domain::ReleaseId>,
    pub downloads: Vec<domain::ReleaseId>,
    pub paused: Option<Paused>,
}

impl App {
    /// The plan for the collection under the current stages and facts, without writing anything.
    pub async fn auto_preview(&self, facts: &dyn AutoFacts) -> Result<AutoPreview, StoreError> {
        let settings = self.read(read_settings).await?;
        let facts = Facts {
            search_on: settings.preferences.auto_search,
            transfer_on: settings.preferences.auto_transfer,
            blocked: blocked(facts),
        };
        // The same scope the pass uses, so the preview and the pass agree on which releases they mean.
        let query = auto_query(&settings);
        let scoped = self.read(move |conn| auto_scoped(conn, &query)).await?;
        let Plan { actions, paused } = plan(facts, &scoped);
        let mut preview = AutoPreview {
            hunts: Vec::new(),
            downloads: Vec::new(),
            paused,
        };
        for action in actions {
            match action {
                Action::Hunt(id) => preview.hunts.push(id),
                Action::DownloadBest(id) => preview.downloads.push(id),
            }
        }
        Ok(preview)
    }
}

/// The one fact a pass cannot read from the store, as the pause reason it means.
fn blocked(facts: &dyn AutoFacts) -> Option<Paused> {
    if !facts.volumes_readable() {
        Some(Paused::VolumeOffline)
    } else if !facts.disk_ok() {
        Some(Paused::DiskFull)
    } else {
        None
    }
}

/// Folders that always exist and a disk that always has room: the default for tests that do not care, and for an
/// install whose guard is off.
#[derive(Debug, Default, Clone, Copy)]
pub struct HealthyAuto;

impl AutoFacts for HealthyAuto {
    fn disk_ok(&self) -> bool {
        true
    }

    fn volumes_readable(&self) -> bool {
        true
    }
}

/// The app's facts: the real disk probe and the real folder reachability, read at each pass so a volume that goes
/// away pauses automation on the next one.
#[derive(Debug)]
pub struct LiveAuto {
    /// The settings the guard needs, read per pass because the guard can be changed while the app runs.
    pub settings: crate::settings::Settings,
    pub space: crate::library::SharedVolumeSpace,
}

impl LiveAuto {
    #[must_use]
    pub fn new(settings: crate::settings::Settings) -> Self {
        Self {
            settings,
            space: crate::library::default_volume_space(),
        }
    }
}

impl AutoFacts for LiveAuto {
    fn disk_ok(&self) -> bool {
        // No folders yet, or a guard that is off: nothing to measure, nothing to block.
        let Some(folders) = self.settings.folders.as_ref() else {
            return true;
        };
        crate::library::require_free_space(self.settings.disk_space, folders, &*self.space).is_ok()
    }

    fn volumes_readable(&self) -> bool {
        self.settings
            .folders
            .as_ref()
            .is_none_or(crate::volumes::folders_listable)
    }
}
