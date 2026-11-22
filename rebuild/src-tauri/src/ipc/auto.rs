//! The auto stages as the page sees them (stories 7.1–7.4): the switches, the window, what blocks them, and how
//! many releases each stage would feed. A pass is the user's click or the app's own loop, never an IPC timer.

use domain::auto_plan::Paused;
use domain::schedule::Schedule;
use dss_core::App;
use dss_core::auto_hunt::LiveAuto;
use dss_core::settings::current_settings as read_settings;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use super::CommandError;

/// Why automation is not starting anything, as the page names it.
#[derive(Debug, Clone, Copy, Serialize, Type)]
#[serde(rename_all = "snake_case")]
pub(super) enum PausedDto {
    BothStagesOff,
    DiskFull,
    VolumeOffline,
}

impl PausedDto {
    const fn of(paused: Option<Paused>) -> Option<Self> {
        match paused {
            None => None,
            Some(Paused::BothStagesOff) => Some(Self::BothStagesOff),
            Some(Paused::DiskFull) => Some(Self::DiskFull),
            Some(Paused::VolumeOffline) => Some(Self::VolumeOffline),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct ScheduleDto {
    /// Minutes from local midnight. Equal start and end means the whole day.
    pub start_minute: u16,
    pub end_minute: u16,
    /// Monday first.
    pub days: Vec<bool>,
}

impl ScheduleDto {
    fn of(schedule: Schedule) -> Self {
        Self {
            start_minute: schedule.start_minute,
            end_minute: schedule.end_minute,
            days: schedule.days.to_vec(),
        }
    }

    fn into_schedule(self) -> Result<Schedule, CommandError> {
        let days: [bool; 7] = self.days.try_into().map_err(|_| CommandError::Invalid {
            message: "a week has seven days".to_owned(),
        })?;
        // 24 * 60 is midnight *ending* the day, the other way to say "the whole day" (`Schedule::ALWAYS`).
        if self.start_minute >= 24 * 60 || self.end_minute > 24 * 60 {
            return Err(CommandError::Invalid {
                message: "a time of day is between 00:00 and 24:00".to_owned(),
            });
        }
        Ok(Schedule::new(self.start_minute, self.end_minute, days))
    }
}

/// What the Auto page shows.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoView {
    pub search_on: bool,
    pub transfer_on: bool,
    /// The auto scope covers the wantlist too.
    pub include_wantlist: bool,
    pub paused: Option<PausedDto>,
    pub schedule: ScheduleDto,
    /// What a pass would hunt now.
    pub hunts: u32,
    /// What a pass would download now.
    pub downloads: u32,
}

/// A pass the user asked for, and what it did.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub(super) struct AutoPassDto {
    pub started: u32,
    pub paused: Option<PausedDto>,
}

async fn view(app: &App) -> Result<AutoView, CommandError> {
    let settings = app.read(read_settings).await?;
    let schedule = app.read(dss_core::settings::stored_schedule).await?;
    let preview = app.auto_preview(&LiveAuto::new(settings.clone())).await?;
    Ok(AutoView {
        search_on: settings.preferences.auto_search,
        transfer_on: settings.preferences.auto_transfer,
        include_wantlist: settings.preferences.auto_include_wantlist,
        paused: PausedDto::of(preview.paused),
        schedule: ScheduleDto::of(schedule),
        hunts: u32::try_from(preview.hunts.len()).unwrap_or(u32::MAX),
        downloads: u32::try_from(preview.downloads.len()).unwrap_or(u32::MAX),
    })
}

/// The stages, the window, what blocks them, and what a pass would do.
#[tauri::command]
#[specta::specta]
pub(super) async fn get_auto(app: State<'_, App>) -> Result<AutoView, CommandError> {
    view(&app).await
}

/// Saves the automation window (S11). Applies at the next claim, without a restart.
#[tauri::command(rename_all = "camelCase")]
#[specta::specta]
pub(super) async fn save_schedule(
    app: State<'_, App>,
    schedule: ScheduleDto,
) -> Result<AutoView, CommandError> {
    app.save_schedule(schedule.into_schedule()?)
        .await
        .map_err(|error| CommandError::Internal {
            message: error.to_string(),
        })?;
    view(&app).await
}

/// One pass now, as if the app's own loop had reached its turn.
#[tauri::command]
#[specta::specta]
pub(super) async fn run_auto_pass(app: State<'_, App>) -> Result<AutoPassDto, CommandError> {
    let settings = app.read(read_settings).await?;
    let pass = app.auto_pass(&LiveAuto::new(settings)).await?;
    Ok(AutoPassDto {
        started: pass.started,
        paused: PausedDto::of(pass.paused),
    })
}
