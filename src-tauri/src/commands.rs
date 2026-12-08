//! App-level IPC commands: settings and the clipboard helper shared with the
//! Endpoint Lab commands.

use std::sync::Arc;

use modelprobe_core::tester::{test_proxy_connectivity, ProxyConfig, ProxyTestOutcome};
use modelprobe_core::Language;
use serde::Deserialize;
use tauri::{AppHandle, Emitter, State};

use crate::events::{UiNavigatePayload, EV_SETTINGS_UPDATED, EV_UI_NAVIGATE};
use crate::settings::Settings;
use crate::state::Shared;

pub(crate) fn write_clipboard(lang: Language, text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new()
        .map_err(|e| crate::i18n::t(lang, crate::i18n::M::ClipboardFailed(&e.to_string())))?;
    clipboard
        .set_text(text)
        .map_err(|e| crate::i18n::t(lang, crate::i18n::M::ClipboardFailed(&e.to_string())))?;
    Ok(())
}

#[tauri::command]
pub fn settings_get(shared: State<'_, Arc<Shared>>) -> Result<Settings, String> {
    Ok(shared.settings())
}

#[tauri::command(rename_all = "camelCase")]
pub async fn settings_update(
    app: AppHandle,
    shared: State<'_, Arc<Shared>>,
    patch: serde_json::Value,
) -> Result<Settings, String> {
    let shared = shared.inner().clone();
    let _write_guard = shared.settings_lock.lock().await;

    let current = shared.settings();
    let next = crate::settings::apply_patch(&current, &patch)?;
    if next.proxy != current.proxy {
        shared
            .rebuild_http_clients(&next.proxy)
            .map_err(|e| crate::i18n::core_error(next.language, &e))?;
    }
    let data_dir = shared.data_dir.clone();
    let next_for_disk = next.clone();
    tokio::task::spawn_blocking(move || crate::settings::save(&data_dir, &next_for_disk))
        .await
        .map_err(|e| e.to_string())??;

    shared.set_settings(next.clone());

    if next.language != current.language {
        crate::relabel_menu(&app, next.language);
    }
    if next.language != current.language || next.show_in_menu_bar != current.show_in_menu_bar {
        crate::tray::sync_tray(&app, next.show_in_menu_bar, next.language);
    }

    let _ = app.emit(EV_SETTINGS_UPDATED, &next);
    Ok(next)
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestProxyInput {
    pub proxy: ProxyConfig,
}

#[tauri::command(rename_all = "camelCase")]
pub async fn settings_test_proxy(input: TestProxyInput) -> Result<ProxyTestOutcome, String> {
    Ok(test_proxy_connectivity(&input.proxy).await)
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenMainWindowInput {
    #[serde(default)]
    pub screen: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub history_run_id: Option<String>,
}

#[tauri::command(rename_all = "camelCase")]
pub fn app_open_main_window(
    app: AppHandle,
    input: OpenMainWindowInput,
) -> Result<serde_json::Value, String> {
    crate::tray::hide_popover(&app);
    crate::show_main_window(&app);
    if input.screen.is_some()
        || input.action.is_some()
        || input.text.is_some()
        || input.history_run_id.is_some()
    {
        let payload = UiNavigatePayload {
            screen: input.screen,
            action: input.action,
            text: input.text,
            history_run_id: input.history_run_id,
        };
        let _ = app.emit_to("main", EV_UI_NAVIGATE, &payload);
    }
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub fn app_hide_tray_popover(app: AppHandle) -> Result<serde_json::Value, String> {
    crate::tray::hide_popover(&app);
    Ok(serde_json::json!({ "ok": true }))
}

#[tauri::command]
pub fn app_toggle_tray_popover(app: AppHandle) -> Result<serde_json::Value, String> {
    crate::tray::toggle_popover(&app, None);
    Ok(serde_json::json!({ "ok": true }))
}
