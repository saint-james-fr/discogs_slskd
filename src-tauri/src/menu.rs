//! The application menu (story 2.3): one place for the actions that are about the app rather than the page, in the
//! order macOS users look for them.
//!
//! Two rules hold this together:
//!
//! - **The menu never reaches into the webview.** "Open library folder", "Statistics" and "Help" tell the window what
//!   to show through the same `Notice` event the rest of the shell already listens to; the menu has no second way in.
//! - **Start and Stop are one item, never two.** Which one it is follows the engine's own state, so the menu cannot
//!   offer "Stop" while nothing runs. Both go through `App::set_engine_paused`, the same flag the supervisor reads.
//!
//! The role-based items (About, Hide, Quit, the edit and window menus) are the platform's own: they do what every Mac
//! app does, and writing them out by hand would only drift.

use dss_core::App;
use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Manager};
use tauri_specta::Event as _;

use crate::ipc::Notice;

/// The menu item ids. They are strings because a menu event carries its id and nothing else.
const ENGINE_START: &str = "engine-start";
const ENGINE_STOP: &str = "engine-stop";
const OPEN_LIBRARY: &str = "open-library";
const OPEN_DOWNLOADS: &str = "open-downloads";
const SHOW_STATISTICS: &str = "show-statistics";
const SHOW_HELP: &str = "show-help";

/// Builds and installs the menu. A failure to build it is not fatal: the app runs without a menu bar rather than not
/// at all.
pub(crate) fn install(handle: &AppHandle) -> tauri::Result<()> {
    let file = Submenu::with_items(
        handle,
        "File",
        true,
        &[
            &MenuItem::with_id(
                handle,
                OPEN_LIBRARY,
                "Open Library Folder",
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                handle,
                OPEN_DOWNLOADS,
                "Open Downloads Folder",
                true,
                None::<&str>,
            )?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::close_window(handle, None)?,
        ],
    )?;
    let soulseek = Submenu::with_items(
        handle,
        "Soulseek",
        true,
        &[
            &MenuItem::with_id(
                handle,
                ENGINE_START,
                "Start Soulseek Engine",
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                handle,
                ENGINE_STOP,
                "Stop Soulseek Engine",
                true,
                None::<&str>,
            )?,
        ],
    )?;
    let view = Submenu::with_items(
        handle,
        "View",
        true,
        &[
            &MenuItem::with_id(handle, SHOW_STATISTICS, "Statistics", true, None::<&str>)?,
            &MenuItem::with_id(handle, SHOW_HELP, "Help", true, None::<&str>)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::fullscreen(handle, None)?,
        ],
    )?;
    let menu = Menu::with_items(
        handle,
        &[
            &Submenu::with_items(
                handle,
                "darksoulseek",
                true,
                &[
                    &PredefinedMenuItem::about(handle, None, None)?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::hide(handle, None)?,
                    &PredefinedMenuItem::hide_others(handle, None)?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::quit(handle, None)?,
                ],
            )?,
            &file,
            &soulseek,
            &Submenu::with_items(
                handle,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(handle, None)?,
                    &PredefinedMenuItem::redo(handle, None)?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::cut(handle, None)?,
                    &PredefinedMenuItem::copy(handle, None)?,
                    &PredefinedMenuItem::paste(handle, None)?,
                    &PredefinedMenuItem::select_all(handle, None)?,
                ],
            )?,
            &view,
            &Submenu::with_items(
                handle,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(handle, None)?,
                    &PredefinedMenuItem::maximize(handle, None)?,
                ],
            )?,
        ],
    )?;
    handle.set_menu(menu)?;
    sync_engine_items(handle);
    Ok(())
}

/// One handler for every item, installed on the app. A copy of each menu is not needed: the ids are the contract.
#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri hands the menu handler its event by value"
)]
pub(crate) fn on_menu_event(handle: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        ENGINE_START => set_paused(handle, false),
        ENGINE_STOP => set_paused(handle, true),
        OPEN_LIBRARY => show(
            handle,
            &Notice::ShowPage {
                page: "library".to_owned(),
            },
        ),
        // Downloads is a folder, not a page: the folder is revealed in the Finder, which is what the label says.
        OPEN_DOWNLOADS => open_downloads(handle),
        SHOW_STATISTICS => show(
            handle,
            &Notice::ShowPage {
                page: "statistics".to_owned(),
            },
        ),
        SHOW_HELP => show(
            handle,
            &Notice::ShowPage {
                page: "help".to_owned(),
            },
        ),
        other => tracing::debug!(item = other, "menu item has no handler"),
    }
}

fn set_paused(handle: &AppHandle, paused: bool) {
    let Some(app) = handle.try_state::<App>() else {
        return;
    };
    app.set_engine_paused(paused);
    sync_engine_items(handle);
}

/// Disables the item that would do nothing. Both stay in the menu, so the pair never jumps around.
fn sync_engine_items(handle: &AppHandle) {
    let paused = handle
        .try_state::<App>()
        .is_some_and(|app| app.engine_paused());
    for (id, enabled) in [(ENGINE_START, paused), (ENGINE_STOP, !paused)] {
        let Some(item) = handle
            .menu()
            .and_then(|menu| menu.get(id))
            .and_then(|item| item.as_menuitem().cloned())
        else {
            continue;
        };
        if let Err(failure) = item.set_enabled(enabled) {
            tracing::warn!(%failure, item = id, "could not enable a menu item");
        }
    }
}

fn show(handle: &AppHandle, notice: &Notice) {
    if let Err(failure) = notice.emit(handle) {
        tracing::warn!(%failure, "the menu could not tell the window what to show");
    }
}

/// Reveals the downloads folder in the file manager. The path is a setting, read now: it may have changed since boot.
fn open_downloads(handle: &AppHandle) {
    let Some(app) = handle.try_state::<App>() else {
        return;
    };
    let app = app.inner().clone();
    let handle = handle.clone();
    tauri::async_runtime::spawn(async move {
        let Ok(settings) = app.read(dss_core::settings::current_settings).await else {
            return;
        };
        let Some(folders) = settings.folders else {
            return;
        };
        if let Err(failure) = open_path(&handle, &folders.downloads) {
            tracing::warn!(%failure, "could not open the downloads folder");
        }
    });
}

/// Opens a folder in the file manager. The opener plugin is the app's one way out to the desktop, and its capability
/// is already narrowed to paths like this one.
fn open_path(handle: &AppHandle, path: &std::path::Path) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt as _;
    handle
        .opener()
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|error| error.to_string())
}
