//! The ModelProbe desktop shell.
//!
//! Deliberately thin. Everything about endpoint discovery, probing and
//! persistence lives in `modelprobe-core`, which has no Tauri dependency — so
//! it stays runnable via `modelprobe-cli` and testable without a WebView.
//! What is here is the window, the app menu, and the IPC surface.

mod commands;
mod events;
mod i18n;
mod settings;
mod state;
mod tester_commands;

use std::sync::Arc;

use modelprobe_core::store::Store;
use modelprobe_core::Language;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::{Emitter, Manager, WindowEvent};

use i18n::{t, M};
use state::Shared;

pub fn run() {
    tauri::Builder::default()
        // Must be first per the plugin's own docs: a second launch has to be
        // able to hand off to the first before anything else initialises.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                // The default is TRACE, which floods the dev terminal with
                // every AppKit window callback.
                .level(log::LevelFilter::Info)
                .level_for("tao", log::LevelFilter::Warn)
                .level_for("wry", log::LevelFilter::Warn)
                .level_for("modelprobe_core", log::LevelFilter::Debug)
                .level_for("modelprobe_app_lib", log::LevelFilter::Debug)
                .build(),
        )
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            // The database can hold saved API keys, so the directory is
            // owner-only. `Store::open` already makes the files 0600.
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Err(error) =
                    std::fs::set_permissions(&data_dir, std::fs::Permissions::from_mode(0o700))
                {
                    tracing::warn!(error = %error, "could not harden the data directory");
                }
            }
            let store = Store::open(data_dir.join("modelprobe.sqlite"))?;
            tracing::info!(data_dir = %data_dir.display(), "ModelProbe store opened");
            let cfg = settings::load(&data_dir);

            let shared = Arc::new(Shared::new(data_dir, store, cfg)?);
            app.manage(shared.clone());

            if let Ok(app_menu) = build_app_menu(app.handle(), shared.settings().language) {
                let _ = app.set_menu(app_menu);
            }

            // Non-blocking background refresh of the models.dev catalog if the
            // cache is missing or older than 24 hours. Failures stay silent and
            // keep the bundled/cached snapshot active.
            tauri::async_runtime::spawn(async move {
                if let Err(err) = shared
                    .models_catalog
                    .refresh(&shared.catalog_http, false)
                    .await
                {
                    tracing::debug!(error = %err, "background models.dev catalog refresh skipped");
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| {
            if event.id.as_ref() == "app_settings" {
                show_main_window(app);
                let payload = events::UiNavigatePayload {
                    screen: Some("settings".into()),
                    action: None,
                };
                let _ = app.emit_to("main", events::EV_UI_NAVIGATE, &payload);
            }
        })
        .on_window_event(|window, event| {
            // Closing the window hides it rather than quitting, like any other
            // macOS app; the Dock icon brings it back and Cmd-Q quits.
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::settings_get,
            commands::settings_update,
            tester_commands::tester_parse_input,
            tester_commands::tester_detect_endpoint,
            tester_commands::tester_probe_models,
            tester_commands::tester_cancel_probe,
            tester_commands::tester_chat_stream,
            tester_commands::tester_peek_clipboard,
            tester_commands::tester_consume_clipboard,
            tester_commands::tester_copy_report,
            tester_commands::tester_presets_list,
            tester_commands::tester_presets_save,
            tester_commands::tester_presets_delete,
            tester_commands::tester_history_list,
            tester_commands::tester_history_delete,
            tester_commands::tester_history_query,
            tester_commands::tester_history_get,
            tester_commands::tester_history_set_pinned,
            tester_commands::tester_history_clear,
            tester_commands::tester_models_catalog_recommend,
            tester_commands::tester_models_catalog_search,
            tester_commands::tester_models_catalog_lookup,
            tester_commands::tester_models_catalog_refresh,
        ])
        .build(tauri::generate_context!())
        .expect("ModelProbe failed to start")
        .run(|app, event| match event {
            // Finder, Spotlight and the Dock reopen an existing macOS process
            // instead of launching a second instance; restore the window.
            #[cfg(target_os = "macos")]
            tauri::RunEvent::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    show_main_window(app);
                }
            }
            tauri::RunEvent::ExitRequested { .. } => {
                let shared = app.state::<Arc<Shared>>().inner().clone();
                tester_commands::cancel_all_runs(&shared);
            }
            _ => {}
        });
}

/// Builds the native macOS menu bar from Tauri's default menu, inserting
/// "Settings…" directly under "About ModelProbe".
fn build_app_menu(app: &tauri::AppHandle, lang: Language) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    #[cfg(target_os = "macos")]
    if let Ok(items) = menu.items() {
        if let Some(tauri::menu::MenuItemKind::Submenu(app_submenu)) = items.first() {
            let settings = MenuItem::with_id(
                app,
                "app_settings",
                t(lang, M::MenuSettings),
                true,
                Some("CmdOrCtrl+,"),
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let _ = app_submenu.insert(&settings, 1);
            let _ = app_submenu.insert(&sep, 2);
        }
    }
    #[cfg(not(target_os = "macos"))]
    let _ = lang;
    Ok(menu)
}

/// Re-labels the native app menu after `settings_update` changes the language.
pub fn relabel_menu(app: &tauri::AppHandle, lang: Language) {
    if let Ok(app_menu) = build_app_menu(app, lang) {
        let _ = app.set_menu(app_menu);
    }
}

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        if let Err(error) = w.show() {
            tracing::warn!(error = %error, "could not show main window");
        }
        if let Err(error) = w.unminimize() {
            tracing::warn!(error = %error, "could not unminimize main window");
        }
        if let Err(error) = w.set_focus() {
            tracing::warn!(error = %error, "could not focus main window");
        }
    }
}
