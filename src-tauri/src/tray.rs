//! System Menu Bar / Tray icon + Liquid Glass Floating Popover mini-workbench.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use modelprobe_core::Language;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{
    AppHandle, Emitter, LogicalSize, Manager, PhysicalPosition, Position, Rect, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder, WindowEvent,
};

use crate::events::{UiNavigatePayload, EV_TRAY_POPOVER_SHOWN, EV_UI_NAVIGATE};
use crate::i18n::{t, M};

pub const TRAY_ID: &str = "modelprobe-tray";
pub const POPOVER_LABEL: &str = "tray-popover";

const POPOVER_WIDTH: f64 = 384.0;
const POPOVER_HEIGHT: f64 = 516.0;
/// Destroy the hidden `tray-popover` WebView after 2 minutes of inactivity so
/// its ~39 MB `WebKit.WebContent` helper process is reclaimed when idle.
const POPOVER_IDLE_RECLAIM_SECS: u64 = 120;

static LAST_POPOVER_BLUR_MS: AtomicU64 = AtomicU64::new(0);
static POPOVER_ACTIVITY_GEN: AtomicU64 = AtomicU64::new(0);

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn build_tray_context_menu(app: &AppHandle, lang: Language) -> tauri::Result<Menu<tauri::Wry>> {
    let open_popover = MenuItem::with_id(
        app,
        "tray_open_popover",
        t(lang, M::TrayOpenPopover),
        true,
        None::<&str>,
    )?;
    let test_clipboard = MenuItem::with_id(
        app,
        "tray_test_clipboard",
        t(lang, M::TrayTestClipboard),
        true,
        None::<&str>,
    )?;
    let sep1 = PredefinedMenuItem::separator(app)?;
    let open_main = MenuItem::with_id(
        app,
        "tray_open_main",
        t(lang, M::TrayOpenMain),
        true,
        None::<&str>,
    )?;
    let open_history = MenuItem::with_id(
        app,
        "tray_open_history",
        t(lang, M::TrayOpenHistory),
        true,
        None::<&str>,
    )?;
    let settings = MenuItem::with_id(
        app,
        "tray_settings",
        t(lang, M::MenuSettings),
        true,
        None::<&str>,
    )?;
    let sep2 = PredefinedMenuItem::separator(app)?;
    let quit = MenuItem::with_id(app, "tray_quit", t(lang, M::MenuQuit), true, None::<&str>)?;

    Menu::with_items(
        app,
        &[
            &open_popover,
            &test_clipboard,
            &sep1,
            &open_main,
            &open_history,
            &settings,
            &sep2,
            &quit,
        ],
    )
}

/// Ensures the system tray icon exists (or updates its visibility and menu language).
pub fn sync_tray(app: &AppHandle, visible: bool, lang: Language) {
    if !visible {
        hide_popover(app);
        if let Some(existing) = app.tray_by_id(TRAY_ID) {
            let _ = existing.set_visible(false);
        }
        return;
    }

    let Ok(menu) = build_tray_context_menu(app, lang) else {
        tracing::warn!("could not build tray context menu");
        return;
    };

    if let Some(existing) = app.tray_by_id(TRAY_ID) {
        let _ = existing.set_menu(Some(menu));
        let _ = existing.set_visible(true);
        return;
    }

    #[cfg(target_os = "macos")]
    let icon_bytes: &[u8] = include_bytes!("../icons/tray-template@2x.png");
    #[cfg(not(target_os = "macos"))]
    let icon_bytes: &[u8] = include_bytes!("../icons/32x32.png");

    let Ok(icon) = Image::from_bytes(icon_bytes) else {
        tracing::warn!("could not decode embedded tray icon");
        return;
    };

    let builder = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .icon_as_template(cfg!(target_os = "macos"))
        .tooltip("ModelProbe")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "tray_open_popover" => toggle_popover(app, None),
            "tray_test_clipboard" => {
                hide_popover(app);
                crate::show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    EV_UI_NAVIGATE,
                    &UiNavigatePayload {
                        screen: Some("lab".into()),
                        action: Some("consumeClipboard".into()),
                        ..Default::default()
                    },
                );
            }
            "tray_open_main" => {
                hide_popover(app);
                crate::show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    EV_UI_NAVIGATE,
                    &UiNavigatePayload {
                        screen: Some("lab".into()),
                        ..Default::default()
                    },
                );
            }
            "tray_open_history" => {
                hide_popover(app);
                crate::show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    EV_UI_NAVIGATE,
                    &UiNavigatePayload {
                        screen: Some("history".into()),
                        ..Default::default()
                    },
                );
            }
            "tray_settings" => {
                hide_popover(app);
                crate::show_main_window(app);
                let _ = app.emit_to(
                    "main",
                    EV_UI_NAVIGATE,
                    &UiNavigatePayload {
                        screen: Some("settings".into()),
                        ..Default::default()
                    },
                );
            }
            "tray_quit" => {
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                rect,
                ..
            } = event
            {
                toggle_popover(tray.app_handle(), Some(rect));
            }
        });

    if let Err(error) = builder.build(app) {
        tracing::warn!(error = %error, "could not create menu bar tray icon");
    }
}

fn schedule_idle_popover_reclaim(app: AppHandle) {
    let gen = POPOVER_ACTIVITY_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(POPOVER_IDLE_RECLAIM_SECS)).await;
        if POPOVER_ACTIVITY_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        if let Some(win) = app.get_webview_window(POPOVER_LABEL) {
            if !win.is_visible().unwrap_or(false) {
                tracing::debug!("reclaiming idle tray-popover webview after inactivity");
                let _ = win.destroy();
            }
        }
    });
}

pub fn hide_popover(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(POPOVER_LABEL) {
        let _ = win.hide();
        schedule_idle_popover_reclaim(app.clone());
    }
}

fn ensure_popover_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(existing) = app.get_webview_window(POPOVER_LABEL) {
        return Ok(existing);
    }

    #[cfg_attr(not(target_os = "macos"), allow(unused_mut))]
    let mut builder = WebviewWindowBuilder::new(
        app,
        POPOVER_LABEL,
        WebviewUrl::App("index.html?window=tray".into()),
    )
    .title("ModelProbe Quick Probe")
    .inner_size(POPOVER_WIDTH, POPOVER_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .visible(false)
    .focused(false)
    .shadow(true);

    #[cfg(target_os = "macos")]
    {
        use tauri::window::{Effect, EffectState, EffectsBuilder};
        builder = builder.effects(
            EffectsBuilder::new()
                .effects([Effect::Popover])
                .state(EffectState::Active)
                .radius(16.0)
                .build(),
        );
    }

    let win = builder.build()?;
    let win_for_event = win.clone();
    let app_for_event = app.clone();
    win.on_window_event(move |event| {
        if let WindowEvent::Focused(false) = event {
            LAST_POPOVER_BLUR_MS.store(now_epoch_ms(), Ordering::Relaxed);
            let _ = win_for_event.hide();
            schedule_idle_popover_reclaim(app_for_event.clone());
        }
    });

    Ok(win)
}

fn position_popover(win: &WebviewWindow, anchor_rect: Option<Rect>) {
    let scale = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten())
        .map(|m| m.scale_factor())
        .unwrap_or(2.0);

    let pop_w_phys = (POPOVER_WIDTH * scale).round() as i32;
    let _ = win.set_size(Size::Logical(LogicalSize::new(
        POPOVER_WIDTH,
        POPOVER_HEIGHT,
    )));

    let monitor = win
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| win.primary_monitor().ok().flatten());

    if let Some(rect) = anchor_rect {
        let (rx, ry) = match rect.position {
            Position::Physical(p) => (p.x, p.y),
            Position::Logical(p) => ((p.x * scale).round() as i32, (p.y * scale).round() as i32),
        };
        let (rw, rh) = match rect.size {
            Size::Physical(s) => (s.width as i32, s.height as i32),
            Size::Logical(s) => (
                (s.width * scale).round() as i32,
                (s.height * scale).round() as i32,
            ),
        };

        let mut x = rx + (rw / 2) - (pop_w_phys / 2);
        let y = ry + rh + (6.0 * scale).round() as i32;

        if let Some(mon) = monitor {
            let mon_pos = mon.position();
            let mon_size = mon.size();
            let pad = (10.0 * scale).round() as i32;
            let min_x = mon_pos.x + pad;
            let max_x = (mon_pos.x + mon_size.width as i32 - pop_w_phys - pad).max(min_x);
            x = x.clamp(min_x, max_x);
        }

        let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
        return;
    }

    // Fallback when opened via keyboard shortcut / menu bar without click coordinates
    if let Some(mon) = monitor {
        let mon_pos = mon.position();
        let mon_size = mon.size();
        let pad = (14.0 * scale).round() as i32;
        let top_inset = (34.0 * scale).round() as i32;
        let x = (mon_pos.x + mon_size.width as i32 - pop_w_phys - pad).max(mon_pos.x + pad);
        let y = mon_pos.y + top_inset;
        let _ = win.set_position(Position::Physical(PhysicalPosition::new(x, y)));
    }
}

pub fn toggle_popover(app: &AppHandle, anchor_rect: Option<Rect>) {
    // If clicking the tray icon just blurred and hid the popover <200ms ago, treat as close.
    let elapsed_since_blur =
        now_epoch_ms().saturating_sub(LAST_POPOVER_BLUR_MS.load(Ordering::Relaxed));
    if anchor_rect.is_some() && elapsed_since_blur < 200 {
        return;
    }

    let Ok(win) = ensure_popover_window(app) else {
        tracing::warn!("could not create tray-popover window");
        return;
    };

    if win.is_visible().unwrap_or(false) {
        let _ = win.hide();
        schedule_idle_popover_reclaim(app.clone());
        return;
    }

    POPOVER_ACTIVITY_GEN.fetch_add(1, Ordering::SeqCst);
    position_popover(&win, anchor_rect);
    let _ = win.show();
    let _ = win.set_focus();
    let _ = app.emit_to(POPOVER_LABEL, EV_TRAY_POPOVER_SHOWN, &serde_json::json!({}));
}
