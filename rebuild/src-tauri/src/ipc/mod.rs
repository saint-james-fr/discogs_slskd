//! The webview's contract: commands, their DTOs and the notice event. `just bindings` turns this module into
//! `web/src/shared/ipc/bindings.ts`; `just check` fails when the two differ.

use domain::ReleaseId;
use dss_core::store::StoreError;
use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::Wry;
use tauri_specta::{Builder, Event, collect_commands, collect_events};

mod auto;
mod diagnostics;
mod engine;
mod legacy;
mod library;
mod maintenance;
mod manual;
mod needs_you;
mod palette;
mod release;
mod report;
mod settings;
mod tools;

/// What the UI hears. `InvalidateAll` when the bridge fell behind and some notices were lost.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Notice {
    ReleaseChanged {
        release: u32,
    },
    /// Ask `get_engine_status` again.
    EngineChanged,
    /// The floor or the tier order changed: every release page's candidates rank differently.
    RankingChanged,
    /// The menu asked for a page (story 2.3). The window is already open — the menu cannot reach a hidden one — so
    /// this only moves the router, which is the one thing a menu item can meaningfully ask for.
    ShowPage {
        page: String,
    },
    InvalidateAll,
}

#[derive(Debug, Clone, Serialize, Type)]
#[serde(tag = "code", rename_all = "snake_case")]
pub enum CommandError {
    /// The user can fix it: a field, a missing step, a refused token.
    Invalid {
        message: String,
    },
    /// Something outside the app (Discogs) didn't answer; trying again later may work.
    Unavailable {
        message: String,
    },
    Internal {
        message: String,
    },
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        Self::Internal {
            message: error.to_string(),
        }
    }
}

pub fn builder() -> Builder<Wry> {
    Builder::<Wry>::new()
        .commands(collect_commands![
            library::list_releases,
            release::get_release,
            release::hunt_release,
            release::skip_release,
            release::unskip_release,
            release::remove_release,
            release::stop_hunt,
            release::download_best,
            release::download_tracks,
            release::download_picks,
            release::search_track_now,
            release::hunt_matching,
            release::hunt_selected,
            needs_you::get_needs_you,
            manual::search_discogs,
            manual::keep_manual_release,
            manual::repick_manual_release,
            manual::apply_discogs_metadata,
            manual::lookup_soulseek,
            manual::download_suggestion,
            palette::palette_hits,
            auto::get_auto,
            diagnostics::get_statistics,
            diagnostics::get_diagnostics,
            diagnostics::get_jobs,
            diagnostics::clear_failed_jobs,
            diagnostics::repair_rollups,
            diagnostics::get_live,
            report::save_library_report,
            report::list_library_reports,
            report::clear_library_reports,
            report::save_report_copy,
            diagnostics::write_diagnostics,
            tools::file_local_file,
            tools::file_tracks,
            tools::delete_untracked,
            tools::library_health,
            tools::check_tracklist,
            tools::refresh_tracklist,
            tools::rename_track,
            tools::rename_tracks,
            tools::write_track_tags,
            tools::enrich_library,
            tools::cancel_cleanup,
            tools::repoint_library_root,
            tools::repoint_preview,
            settings::save_auto_scope,
            auto::save_schedule,
            auto::run_auto_pass,
            maintenance::get_running,
            maintenance::clear_search_queue,
            maintenance::cancel_all_downloads,
            maintenance::stop_all_automation,
            maintenance::get_connections,
            maintenance::get_app_info,
            release::get_handling,
            release::cancel_transfers,
            release::cancel_transfer,
            release::retry_release,
            release::retry_matching,
            settings::get_settings,
            settings::save_folders,
            settings::connect_discogs,
            settings::disconnect_discogs,
            settings::sync_discogs,
            settings::save_preferences,
            settings::finish_onboarding,
            engine::get_engine_status,
            engine::save_soulseek_account,
            engine::use_external_engine,
            engine::use_bundled_engine,
            engine::check_listen_port,
            legacy::get_legacy_status,
            legacy::import_legacy,
        ])
        .events(collect_events![Notice, manual::LookupProgress])
        .disable_serde_phases()
        .mocks()
}

pub fn ipc_id(id: ReleaseId) -> Result<u32, CommandError> {
    u32::try_from(id.0).map_err(|_| CommandError::Internal {
        message: format!("release id {} does not fit the IPC id type", id.0),
    })
}
