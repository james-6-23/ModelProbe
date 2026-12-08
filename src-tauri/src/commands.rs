//! App-level IPC commands: settings and the clipboard helper shared with the
//! Endpoint Lab commands.

use std::sync::Arc;

use modelprobe_core::Language;
use tauri::{AppHandle, Emitter, State};

use crate::events::EV_SETTINGS_UPDATED;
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
    let data_dir = shared.data_dir.clone();
    let next_for_disk = next.clone();
    tokio::task::spawn_blocking(move || crate::settings::save(&data_dir, &next_for_disk))
        .await
        .map_err(|e| e.to_string())??;

    shared.set_settings(next.clone());

    if next.language != current.language {
        crate::relabel_menu(&app, next.language);
    }

    let _ = app.emit(EV_SETTINGS_UPDATED, &next);
    Ok(next)
}
