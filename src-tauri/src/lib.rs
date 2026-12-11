//! The ModelProbe desktop shell.
//!
//! Deliberately thin. Everything about endpoint discovery, probing and
//! persistence lives in `modelprobe-core`, which has no Tauri dependency — so
//! it stays runnable via `modelprobe-cli` and testable without a WebView.
//! What is here is the window, the app menu, and the IPC surface.

mod about;
mod clipboard;
mod commands;
mod events;
mod i18n;
mod settings;
mod state;
mod tester_commands;
mod tray;

use std::sync::{Arc, OnceLock};
use std::time::Duration;

use modelprobe_core::store::Store;
use modelprobe_core::Language;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{Emitter, Manager, WindowEvent};
use tauri_plugin_opener::OpenerExt;

use i18n::{t, M};
use state::Shared;

static DESKTOP_RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn init_compact_tokio_runtime() -> &'static tokio::runtime::Runtime {
    DESKTOP_RUNTIME.get_or_init(|| {
        // Bound async I/O workers to 2..=4 instead of 1-per-core (10..32 on
        // modern desktops) and expire idle blocking threads after 15 seconds.
        let workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(2);
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(workers)
            .max_blocking_threads(8)
            .thread_keep_alive(Duration::from_secs(15))
            .thread_name("mp-worker")
            .enable_all()
            .build()
            .expect("failed to initialize ModelProbe Tokio runtime");
        tauri::async_runtime::set(rt.handle().clone());
        rt
    })
}

pub fn run() {
    let _rt_guard = init_compact_tokio_runtime().enter();

    tauri::Builder::default()
        // Must be first per the plugin's own docs: a second launch has to be
        // able to hand off to the first before anything else initialises.
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }))
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_denylist(&[tray::POPOVER_LABEL, about::ABOUT_LABEL])
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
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

            let initial_lang = shared.settings().language;
            let show_in_menu_bar = shared.settings().show_in_menu_bar;
            if let Ok(app_menu) = build_app_menu(app.handle(), initial_lang) {
                let _ = app.set_menu(app_menu);
            }
            tray::sync_tray(app.handle(), show_in_menu_bar, initial_lang);

            // Pre-build the About window (hidden) so the first open is
            // instant and pays no window/page-creation cost.
            about::prewarm(app.handle());

            // Non-blocking background refresh of the models.dev catalog if the
            // cache is missing or older than 24 hours. Failures stay silent and
            // keep the bundled/cached snapshot active.
            tauri::async_runtime::spawn(async move {
                if let Err(err) = shared
                    .models_catalog
                    .refresh(&shared.catalog_http(), false)
                    .await
                {
                    tracing::debug!(error = %err, "background models.dev catalog refresh skipped");
                }
            });

            Ok(())
        })
        .on_menu_event(|app, event| match event.id.as_ref() {
            "app_settings" | "nav_settings" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("settings".into()),
                        ..Default::default()
                    },
                );
            }
            "check_updates" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("settings".into()),
                        action: Some("checkUpdates".into()),
                        ..Default::default()
                    },
                );
            }
            "nav_lab" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("lab".into()),
                        ..Default::default()
                    },
                );
            }
            "nav_history" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("history".into()),
                        ..Default::default()
                    },
                );
            }
            "probe_new_session" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("lab".into()),
                        action: Some("newSession".into()),
                        ..Default::default()
                    },
                );
            }
            "probe_clipboard" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("lab".into()),
                        action: Some("consumeClipboard".into()),
                        ..Default::default()
                    },
                );
            }
            "toggle_lab_rail" => {
                tray::hide_popover(app);
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        screen: Some("lab".into()),
                        action: Some("toggleRail".into()),
                        ..Default::default()
                    },
                );
            }
            "toggle_theme" => {
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        action: Some("toggleTheme".into()),
                        ..Default::default()
                    },
                );
            }
            "sync_models_catalog" => {
                show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    events::EV_UI_NAVIGATE,
                    &events::UiNavigatePayload {
                        action: Some("syncCatalog".into()),
                        ..Default::default()
                    },
                );
            }
            "toggle_tray_popover" => {
                tray::toggle_popover(app, None);
            }
            "app_about" => {
                tray::hide_popover(app);
                about::show_about(app);
            }
            "help_github" => {
                let _ = app
                    .opener()
                    .open_url("https://github.com/james-6-23/ModelProbe", None::<&str>);
            }
            "help_issues" => {
                let _ = app.opener().open_url(
                    "https://github.com/james-6-23/ModelProbe/issues",
                    None::<&str>,
                );
            }
            _ => {}
        })
        .on_window_event(|window, event| {
            // The About window hides on close instead of being destroyed, so
            // reopening it is instant (the webview stays warm).
            if window.label() == about::ABOUT_LABEL {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
                return;
            }
            // Closing the window hides it rather than quitting, like any other
            // macOS app; the Dock icon brings it back and Cmd-Q quits.
            // On Windows/Linux there is no Dock Reopen event, so closing quits cleanly.
            #[cfg(target_os = "macos")]
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                    sync_dock_icon(window.app_handle(), false);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::settings_get,
            commands::settings_update,
            commands::settings_test_proxy,
            commands::app_open_main_window,
            commands::app_hide_tray_popover,
            commands::app_toggle_tray_popover,
            tester_commands::tester_parse_input,
            tester_commands::tester_detect_endpoint,
            tester_commands::tester_probe_models,
            tester_commands::tester_cancel_probe,
            tester_commands::tester_record_probe_run,
            tester_commands::tester_chat_stream,
            tester_commands::tester_generate_image,
            tester_commands::tester_generate_speech,
            tester_commands::tester_peek_clipboard,
            tester_commands::tester_consume_clipboard,
            tester_commands::tester_copy_report,
            tester_commands::tester_presets_list,
            tester_commands::tester_presets_save,
            tester_commands::tester_presets_delete,
            tester_commands::tester_history_list,
            tester_commands::tester_history_delete,
            tester_commands::tester_history_query,
            tester_commands::tester_history_model_records,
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
                shared.store.checkpoint_truncate();
            }
            _ => {}
        });
}

/// Builds the complete bilingual native application menu bar:
/// `ModelProbe` (macOS) · `验真 / Probe` · `编辑 / Edit` · `视图 / View` · `窗口 / Window` · `帮助 / Help`.
fn build_app_menu(app: &tauri::AppHandle, lang: Language) -> tauri::Result<Menu<tauri::Wry>> {
    #[cfg(target_os = "macos")]
    let app_submenu = {
        // Custom item instead of `PredefinedMenuItem::about`: the native
        // standard panel is a bare icon plus a duplicated version string,
        // while the custom window below carries links and copyright.
        let about = MenuItem::with_id(app, "app_about", t(lang, M::MenuAbout), true, None::<&str>)?;
        let check_updates = MenuItem::with_id(
            app,
            "check_updates",
            t(lang, M::MenuCheckUpdates),
            true,
            None::<&str>,
        )?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let settings = MenuItem::with_id(
            app,
            "app_settings",
            t(lang, M::MenuSettings),
            true,
            None::<&str>,
        )?;
        let sep2 = PredefinedMenuItem::separator(app)?;
        let services = PredefinedMenuItem::services(app, Some(&t(lang, M::MenuServices)))?;
        let sep3 = PredefinedMenuItem::separator(app)?;
        let hide = PredefinedMenuItem::hide(app, Some(&t(lang, M::MenuHide)))?;
        let hide_others = PredefinedMenuItem::hide_others(app, Some(&t(lang, M::MenuHideOthers)))?;
        let show_all = PredefinedMenuItem::show_all(app, Some(&t(lang, M::MenuShowAll)))?;
        let sep4 = PredefinedMenuItem::separator(app)?;
        let quit = PredefinedMenuItem::quit(app, Some(&t(lang, M::MenuQuit)))?;
        Submenu::with_items(
            app,
            "ModelProbe",
            true,
            &[
                &about,
                &check_updates,
                &sep1,
                &settings,
                &sep2,
                &services,
                &sep3,
                &hide,
                &hide_others,
                &show_all,
                &sep4,
                &quit,
            ],
        )?
    };

    let probe_submenu = {
        let new_probe = MenuItem::with_id(
            app,
            "probe_new_session",
            t(lang, M::MenuNewProbe),
            true,
            None::<&str>,
        )?;
        let clip_probe = MenuItem::with_id(
            app,
            "probe_clipboard",
            t(lang, M::MenuClipboardProbe),
            true,
            None::<&str>,
        )?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let toggle_tray = MenuItem::with_id(
            app,
            "toggle_tray_popover",
            t(lang, M::MenuToggleTrayPopover),
            true,
            None::<&str>,
        )?;
        let sync_catalog = MenuItem::with_id(
            app,
            "sync_models_catalog",
            t(lang, M::MenuSyncCatalog),
            true,
            None::<&str>,
        )?;
        #[cfg(not(target_os = "macos"))]
        let sep_non_mac = PredefinedMenuItem::separator(app)?;
        #[cfg(not(target_os = "macos"))]
        let quit_non_mac = PredefinedMenuItem::quit(app, Some(&t(lang, M::MenuQuit)))?;

        #[cfg(target_os = "macos")]
        {
            Submenu::with_items(
                app,
                t(lang, M::MenuSubProbe),
                true,
                &[&new_probe, &clip_probe, &sep1, &toggle_tray, &sync_catalog],
            )?
        }
        #[cfg(not(target_os = "macos"))]
        {
            Submenu::with_items(
                app,
                t(lang, M::MenuSubProbe),
                true,
                &[
                    &new_probe,
                    &clip_probe,
                    &sep1,
                    &toggle_tray,
                    &sync_catalog,
                    &sep_non_mac,
                    &quit_non_mac,
                ],
            )?
        }
    };

    let edit_submenu = {
        let undo = PredefinedMenuItem::undo(app, Some(&t(lang, M::MenuUndo)))?;
        let redo = PredefinedMenuItem::redo(app, Some(&t(lang, M::MenuRedo)))?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let cut = PredefinedMenuItem::cut(app, Some(&t(lang, M::MenuCut)))?;
        let copy = PredefinedMenuItem::copy(app, Some(&t(lang, M::MenuCopy)))?;
        let paste = PredefinedMenuItem::paste(app, Some(&t(lang, M::MenuPaste)))?;
        let select_all = PredefinedMenuItem::select_all(app, Some(&t(lang, M::MenuSelectAll)))?;
        Submenu::with_items(
            app,
            t(lang, M::MenuSubEdit),
            true,
            &[&undo, &redo, &sep1, &cut, &copy, &paste, &select_all],
        )?
    };

    let view_submenu = {
        let nav_lab =
            MenuItem::with_id(app, "nav_lab", t(lang, M::MenuNavLab), true, None::<&str>)?;
        let nav_history = MenuItem::with_id(
            app,
            "nav_history",
            t(lang, M::MenuNavHistory),
            true,
            None::<&str>,
        )?;
        let nav_settings = MenuItem::with_id(
            app,
            "nav_settings",
            t(lang, M::MenuNavSettings),
            true,
            None::<&str>,
        )?;
        let sep1 = PredefinedMenuItem::separator(app)?;
        let toggle_rail = MenuItem::with_id(
            app,
            "toggle_lab_rail",
            t(lang, M::MenuToggleRail),
            true,
            None::<&str>,
        )?;
        let toggle_theme = MenuItem::with_id(
            app,
            "toggle_theme",
            t(lang, M::MenuToggleTheme),
            true,
            None::<&str>,
        )?;
        #[cfg(target_os = "macos")]
        let sep2 = PredefinedMenuItem::separator(app)?;
        #[cfg(target_os = "macos")]
        let fullscreen = PredefinedMenuItem::fullscreen(app, Some(&t(lang, M::MenuFullscreen)))?;

        #[cfg(target_os = "macos")]
        {
            Submenu::with_items(
                app,
                t(lang, M::MenuSubView),
                true,
                &[
                    &nav_lab,
                    &nav_history,
                    &nav_settings,
                    &sep1,
                    &toggle_rail,
                    &toggle_theme,
                    &sep2,
                    &fullscreen,
                ],
            )?
        }
        #[cfg(not(target_os = "macos"))]
        {
            Submenu::with_items(
                app,
                t(lang, M::MenuSubView),
                true,
                &[
                    &nav_lab,
                    &nav_history,
                    &nav_settings,
                    &sep1,
                    &toggle_rail,
                    &toggle_theme,
                ],
            )?
        }
    };

    let window_submenu = {
        let minimize = PredefinedMenuItem::minimize(app, Some(&t(lang, M::MenuMinimize)))?;
        let zoom = PredefinedMenuItem::maximize(app, Some(&t(lang, M::MenuZoom)))?;
        let sep = PredefinedMenuItem::separator(app)?;
        let close = PredefinedMenuItem::close_window(app, Some(&t(lang, M::MenuCloseWindow)))?;
        Submenu::with_items(
            app,
            t(lang, M::MenuSubWindow),
            true,
            &[&minimize, &zoom, &sep, &close],
        )?
    };

    let help_submenu = {
        let github = MenuItem::with_id(
            app,
            "help_github",
            t(lang, M::MenuHelpGithub),
            true,
            None::<&str>,
        )?;
        let issues = MenuItem::with_id(
            app,
            "help_issues",
            t(lang, M::MenuHelpIssues),
            true,
            None::<&str>,
        )?;
        // On macOS the app menu already carries "About ModelProbe"; on
        // Windows/Linux Help is the only place it can live.
        #[cfg(not(target_os = "macos"))]
        let about = MenuItem::with_id(app, "app_about", t(lang, M::MenuAbout), true, None::<&str>)?;

        #[cfg(target_os = "macos")]
        {
            Submenu::with_items(app, t(lang, M::MenuSubHelp), true, &[&github, &issues])?
        }
        #[cfg(not(target_os = "macos"))]
        {
            Submenu::with_items(
                app,
                t(lang, M::MenuSubHelp),
                true,
                &[&about, &github, &issues],
            )?
        }
    };

    #[cfg(target_os = "macos")]
    {
        Menu::with_items(
            app,
            &[
                &app_submenu,
                &probe_submenu,
                &edit_submenu,
                &view_submenu,
                &window_submenu,
                &help_submenu,
            ],
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        Menu::with_items(
            app,
            &[
                &probe_submenu,
                &edit_submenu,
                &view_submenu,
                &window_submenu,
                &help_submenu,
            ],
        )
    }
}

/// Re-labels the native app menu after `settings_update` changes the language.
pub fn relabel_menu(app: &tauri::AppHandle, lang: Language) {
    if let Ok(app_menu) = build_app_menu(app, lang) {
        let _ = app.set_menu(app_menu);
    }
}

/// Shows or hides the macOS Dock icon for the current main-window state: it is
/// hidden only while the main window is closed, the user opted in, and the
/// menu bar icon is there as a way back.
#[cfg(target_os = "macos")]
pub fn sync_dock_icon(app: &tauri::AppHandle, main_visible: bool) {
    let settings = app.state::<Arc<Shared>>().settings();
    let hide = !main_visible && settings.hide_dock_icon_when_closed && settings.show_in_menu_bar;
    let policy = if hide {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    };
    if let Err(error) = app.set_activation_policy(policy) {
        tracing::warn!(error = %error, "could not update the Dock icon visibility");
    }
}

/// Re-evaluates the Dock icon after a settings change, e.g. turning the
/// option off while the main window is closed brings the icon back at once.
#[cfg(target_os = "macos")]
pub fn refresh_dock_icon(app: &tauri::AppHandle) {
    let main_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(true);
    sync_dock_icon(app, main_visible);
}

pub fn show_main_window(app: &tauri::AppHandle) {
    // Restore the Dock icon (and the app menu) before the window comes back.
    #[cfg(target_os = "macos")]
    sync_dock_icon(app, true);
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
