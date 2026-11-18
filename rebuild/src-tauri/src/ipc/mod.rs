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
mod library;
mod manual;
mod needs_you;
mod palette;
mod release;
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
            release::stop_hunt,
            release::download_best,
            release::download_tracks,
            release::search_track_now,
            release::hunt_matching,
            needs_you::get_needs_you,
            manual::search_discogs,
            manual::keep_manual_release,
            manual::recent_manual_searches,
            palette::palette_hits,
            auto::get_auto,
            diagnostics::get_statistics,
            diagnostics::get_diagnostics,
            diagnostics::write_diagnostics,
            tools::find_duplicates,
            tools::retag_and_rename,
            tools::repoint_library_root,
            settings::save_auto_scope,
            auto::save_schedule,
            auto::run_auto_pass,
            release::get_handling,
            release::cancel_transfers,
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
        ])
        .events(collect_events![Notice])
        .disable_serde_phases()
        .mocks()
}

pub fn ipc_id(id: ReleaseId) -> Result<u32, CommandError> {
    u32::try_from(id.0).map_err(|_| CommandError::Internal {
        message: format!("release id {} does not fit the IPC id type", id.0),
    })
}
