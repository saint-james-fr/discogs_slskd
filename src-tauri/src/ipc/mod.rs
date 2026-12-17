//! The webview's contract: commands, their DTOs and the notice event. `just bindings` turns this module into
//! `web/src/shared/ipc/bindings.ts`; `just check` fails when the two differ.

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
        /// Filed paths or album folder changed; on-disk artwork may differ.
        #[serde(default)]
        library_disk: bool,
    },
    /// Ask `get_engine_status` again.
    EngineChanged,
    /// The floor or the tier order changed: every release page's candidates rank differently.
    RankingChanged,
    /// The stored settings changed: every page that shows them rereads.
    SettingsChanged,
    /// The menu asked for a page (story 2.3). The window is already open — the menu cannot reach a hidden one — so
    /// this only moves the router, which is the one thing a menu item can meaningfully ask for.
    ShowPage {
        page: String,
    },
    InvalidateAll,
}

pub use dss_api::CommandError;

/// What every Tauri command takes: the same surface the daemon's HTTP routes call.
pub(crate) type Api = dss_api::Api<crate::AppDiscogs, crate::AppEngine, crate::AppConnect>;

pub fn builder() -> Builder<Wry> {
    Builder::<Wry>::new()
        .commands(collect_commands![
            library::list_releases,
            release::list_active_transfers,
            release::get_release,
            release::hunt_release,
            release::skip_release,
            release::unskip_release,
            release::remove_release,
            release::apply_discogs_cover_art,
            release::scan_release_artwork,
            release::apply_on_disk_artwork_variant,
            release::stop_hunt,
            release::download_best,
            release::download_best_unverified,
            release::download_tracks,
            release::download_picks,
            release::search_track_now,
            release::set_track_wanted,
            release::hunt_track,
            release::hunt_matching,
            release::hunt_selected,
            needs_you::get_needs_you,
            manual::search_discogs,
            manual::keep_manual_release,
            manual::repick_manual_release,
            manual::apply_discogs_metadata,
            manual::lookup_soulseek,
            manual::download_suggestion,
            manual::download_suggestion_unverified,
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
            report::read_library_report,
            diagnostics::write_diagnostics,
            tools::file_local_file,
            tools::file_tracks,
            tools::delete_untracked,
            tools::delete_filed_track,
            tools::remove_track,
            tools::delete_release_files,
            tools::read_library_path_log,
            tools::library_maintenance,
            tools::load_library_maintenance,
            tools::apply_library_maintenance,
            tools::check_tracklist,
            tools::refresh_tracklist,
            tools::rename_track,
            tools::rename_tracks,
            tools::clear_stale_filed,
            tools::adopt_orphan_folder,
            tools::drop_duplicate_copy,
            tools::write_track_tags,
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
            maintenance::check_for_update,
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
        .events(collect_events![
            Notice,
            manual::LookupProgress,
            tools::MaintenanceProgress
        ])
        .disable_serde_phases()
        .mocks()
}

pub use dss_api::ipc_id;
