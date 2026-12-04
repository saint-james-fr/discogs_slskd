//! The test-facing command surface: one method per user intent, each going through `handle` and checking that it
//! announced exactly what it committed.

use std::collections::BTreeSet;
use std::sync::Arc;

use domain::{Input, MixPick, PeerName, Position, ReleaseId};
use dss_core::Notice;
use dss_core::clock::Clock;
use dss_core::jobs::Origin;
use dss_core::release::{HandleError, ListQuery};
use dss_core::settings::{Folders, Preferences, SettingsError, SettingsView};

use crate::slskd::FakeConnect;
use crate::world::World;

#[derive(Debug)]
pub struct User<'w> {
    world: &'w mut World,
}

impl<'w> User<'w> {
    pub(crate) const fn new(world: &'w mut World) -> Self {
        Self { world }
    }
}

impl User<'_> {
    pub fn connect_discogs(self, token: &str) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        let discogs = Arc::clone(&self.world.discogs);
        let token = token.to_owned();
        self.world.settings_command("connect Discogs", async move {
            app.connect_discogs(&*discogs, &token).await
        })
    }

    pub fn disconnect_discogs(self) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world
            .settings_command("disconnect Discogs", async move {
                app.disconnect_discogs().await
            })
    }

    /// "Sync now". Only queues the sync; `run_until_idle` runs it.
    pub fn sync_discogs(self, full: bool) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        let label = if full {
            "full Discogs sync"
        } else {
            "Discogs sync"
        };
        self.world
            .settings_command(label, async move { app.sync_discogs(full).await })
    }

    pub fn save_folders(self, folders: Folders) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world.settings_command(
            "save folders",
            async move { app.save_folders(folders).await },
        )
    }

    /// A changed floor or tier order must announce itself once, since every release ranks differently.
    pub fn save_preferences(self, preferences: Preferences) -> Result<SettingsView, SettingsError> {
        let world = self.world;
        let before = world.settings().settings.preferences;
        let app = world.app.clone();
        let reranks = before.quality_floor != preferences.quality_floor
            || before.tier_order != preferences.tier_order;
        world.settings_command_announcing(
            "save preferences",
            if reranks {
                &[Notice::RankingChanged]
            } else {
                &[]
            },
            async move { app.save_preferences(preferences).await },
        )
    }

    pub fn save_soulseek_account(
        self,
        username: &str,
        password: &str,
        confirm_swap: bool,
    ) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        let (username, password) = (username.to_owned(), password.to_owned());
        let label = format!("save Soulseek account {username:?}");
        self.world.settings_command(&label, async move {
            app.save_soulseek_account(&username, &password, confirm_swap)
                .await
        })
    }

    /// Any address reaches the World's `FakeSlskd`.
    pub fn use_external_engine(
        self,
        url: &str,
        api_key: &str,
    ) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        let connect = FakeConnect::new(Arc::clone(&self.world.slskd));
        let (url, api_key) = (url.to_owned(), api_key.to_owned());
        let label = format!("use external slskd {url:?}");
        self.world.settings_command(&label, async move {
            app.use_external_engine(&connect, &url, &api_key).await
        })
    }

    pub fn use_bundled_engine(self) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world
            .settings_command("use bundled slskd", async move {
                app.use_bundled_engine().await
            })
    }

    pub fn finish_onboarding(self) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world.settings_command(
            "finish onboarding",
            async move { app.finish_onboarding().await },
        )
    }

    pub fn hunt(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world.handle(release, Input::HuntRelease, Origin::User)
    }

    /// "Hunt these" from the library selection. A release with nothing wanted is wanted first by the command,
    /// so the selection path differs from `hunt` (which is the bare domain input, and still refuses it).
    pub fn hunt_selected(self, releases: &[ReleaseId]) -> Result<u32, HandleError> {
        self.world
            .runtime
            .block_on(self.world.app.hunt_ids(releases.to_vec()))
    }

    /// "Search now" on one missing track: its search runs whatever wait it had (P8).
    pub fn search_now(self, release: ReleaseId, position: &str) -> Result<(), HandleError> {
        self.world.handle(
            release,
            Input::SearchTrackNow {
                position: Position::from(position),
            },
            Origin::User,
        )
    }

    /// "Try now" on one release: queue the best source again, whatever wait its tracks were on (10.1).
    pub fn retry_release(self, release: ReleaseId) -> Result<(), HandleError> {
        let world = self.world;
        let before = world.history_by_release();
        let result = world.runtime.block_on(world.app.retry_release(release));
        let outcome = match &result {
            Ok(()) => "ok".to_owned(),
            Err(error) => format!("refused: {error}"),
        };
        world.timeline.record(
            world.clock.now(),
            "user",
            format!("retry release {} → {outcome}", release.0),
        );
        let after = world.history_by_release();
        let committed = after.get(&release) != before.get(&release);
        world.check_notices(release, committed, false);
        result
    }

    /// "Retry these" over the library filter (10.5). Returns how many retries started.
    pub fn retry_matching(self, query: ListQuery) -> Result<u32, HandleError> {
        let world = self.world;
        let before = world.history_by_release();
        let label = format!("retry matching {query:?}");
        let result = world.runtime.block_on(world.app.retry_matching(query));
        let outcome = match &result {
            Ok(started) => format!("started {started}"),
            Err(error) => format!("refused: {error}"),
        };
        world
            .timeline
            .record(world.clock.now(), "user", format!("{label} → {outcome}"));
        let after = world.history_by_release();
        let committed: BTreeSet<ReleaseId> = after
            .iter()
            .filter(|(release, rows)| before.get(*release) != Some(*rows))
            .map(|(release, _)| *release)
            .collect();
        let announced: BTreeSet<ReleaseId> = world
            .drain_notices()
            .into_iter()
            .filter_map(|notice| match notice {
                Notice::ReleaseChanged { release, .. } => Some(release),
                Notice::JobsChanged(_)
                | Notice::EngineChanged
                | Notice::RankingChanged
                | Notice::SettingsChanged => None,
            })
            .collect();
        assert_eq!(
            announced,
            committed,
            "each retried release announces itself once\n{}",
            world.timeline.render()
        );
        result
    }

    /// "Hunt these" over the library filter. Returns how many hunts started; each announces its release.
    pub fn hunt_matching(self, query: ListQuery) -> Result<u32, HandleError> {
        let world = self.world;
        let before = world.history_by_release();
        let label = format!("hunt matching {query:?}");
        let result = world.runtime.block_on(world.app.hunt_matching(query));
        let outcome = match &result {
            Ok(started) => format!("started {started}"),
            Err(error) => format!("refused: {error}"),
        };
        world
            .timeline
            .record(world.clock.now(), "user", format!("{label} → {outcome}"));
        let after = world.history_by_release();
        let committed: BTreeSet<ReleaseId> = after
            .iter()
            .filter(|(release, rows)| before.get(*release) != Some(*rows))
            .map(|(release, _)| *release)
            .collect();
        let announced: BTreeSet<ReleaseId> = world
            .drain_notices()
            .into_iter()
            .filter_map(|notice| match notice {
                Notice::ReleaseChanged { release, .. } | Notice::JobsChanged(release) => {
                    Some(release)
                }
                Notice::EngineChanged | Notice::RankingChanged | Notice::SettingsChanged => None,
            })
            .collect();
        assert_eq!(
            announced,
            committed,
            "each started hunt announces its release\n{}",
            world.timeline.render()
        );
        result
    }

    pub fn stop_hunt(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world.handle(release, Input::StopHunt, Origin::User)
    }

    /// Never hunt this release, until [`unskip`](Self::unskip).
    pub fn skip(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world.handle(release, Input::SkipRelease, Origin::User)
    }

    /// "Let's hunt": clear the skip, want every track, and start a hunt.
    pub fn unskip(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world
            .handle(release, Input::UnskipRelease, Origin::User)
    }

    /// Forget the release, as the release page's Remove button does.
    pub fn remove(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world
            .runtime
            .block_on(self.world.app.remove_release(release))
    }

    /// Saves the auto stages' library filter (story 7.2).
    pub fn save_auto_scope(
        self,
        scope: dss_core::settings::auto_scope::AutoScope,
    ) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world.settings_command("save auto scope", async move {
            app.save_auto_scope(scope).await
        })
    }

    /// Saves the automation window (S11).
    pub fn save_schedule(self, schedule: domain::Schedule) -> Result<SettingsView, SettingsError> {
        let app = self.world.app.clone();
        self.world.settings_command(
            "save schedule",
            async move { app.save_schedule(schedule).await },
        )
    }

    /// Cancel the release's running downloads (story 6.2).
    pub fn cancel_transfers(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world
            .handle(release, Input::CancelTransfers, Origin::User)
    }

    pub fn download_best(self, release: ReleaseId) -> Result<(), HandleError> {
        self.world
            .handle(release, Input::DownloadBest, Origin::User)
    }

    pub fn download_tracks(
        self,
        release: ReleaseId,
        positions: &[&str],
    ) -> Result<(), HandleError> {
        self.world.handle(
            release,
            Input::DownloadTracks {
                positions: positions
                    .iter()
                    .map(|position| Position::from(*position))
                    .collect(),
            },
            Origin::User,
        )
    }

    /// Queue a mixed download: each tuple is `(position, peer, remote_path)`.
    pub fn queue_mix(
        self,
        release: ReleaseId,
        picks: &[(impl AsRef<str>, impl AsRef<str>, impl AsRef<str>)],
    ) -> Result<(), HandleError> {
        self.world.handle(
            release,
            Input::DownloadPicks {
                picks: picks
                    .iter()
                    .map(|(position, peer, path)| MixPick {
                        position: Position::from(position.as_ref()),
                        peer: PeerName::from(peer.as_ref()),
                        remote_path: path.as_ref().to_owned(),
                    })
                    .collect(),
                whole_release: false,
            },
            Origin::User,
        )
    }

    pub fn untick(self, release: ReleaseId, position: &str) -> Result<(), HandleError> {
        self.set_wanted(release, position, false)
    }

    pub fn tick(self, release: ReleaseId, position: &str) -> Result<(), HandleError> {
        self.set_wanted(release, position, true)
    }

    fn set_wanted(
        self,
        release: ReleaseId,
        position: &str,
        wanted: bool,
    ) -> Result<(), HandleError> {
        self.world.handle(
            release,
            Input::SetTrackWanted {
                position: Position::from(position),
                wanted,
            },
            Origin::User,
        )
    }

    /// "Clear search queue" (14.5): every hunting release stops, and each announces itself once.
    pub fn clear_hunts(self) -> Result<dss_core::danger::Stopped, SettingsError> {
        let world = self.world;
        let before = world.history_by_release();
        let result = world.runtime.block_on(world.app.clear_hunts());
        world.settings_outcome("clear search queue", &result);
        world.check_stopped(&before, result.as_ref().ok());
        result.map_err(SettingsError::Store)
    }

    /// "Cancel all downloads" (14.5).
    pub fn cancel_all_transfers(self) -> Result<dss_core::danger::Stopped, SettingsError> {
        let world = self.world;
        let before = world.history_by_release();
        let result = world.runtime.block_on(world.app.cancel_all_transfers());
        world.settings_outcome("cancel all downloads", &result);
        world.check_stopped(&before, result.as_ref().ok());
        result.map_err(SettingsError::Store)
    }

    /// "Stop all automation" (14.5): the stages off, optionally the downloads too.
    pub fn stop_automation(
        self,
        cancel_downloads: bool,
    ) -> Result<dss_core::danger::Stopped, SettingsError> {
        let world = self.world;
        let before = world.history_by_release();
        let label = if cancel_downloads {
            "stop all automation and downloads"
        } else {
            "stop all automation"
        };
        let result = world
            .runtime
            .block_on(world.app.stop_automation(cancel_downloads));
        world.settings_outcome(label, &result);
        world.check_stopped(&before, result.as_ref().ok());
        result
    }
}
