//! Desktop settings, persisted as `settings.json` next to the database.
//!
//! Kept out of SQLite on purpose: `modelprobe-core` owns the schema and has no
//! opinion about GUI configuration.

use std::path::{Path, PathBuf};

use modelprobe_core::tester::{validate_proxy_config, ProxyConfig};
use modelprobe_core::Language;
use serde::{Deserialize, Serialize};

use crate::i18n::{t, M};

/// Mirrors `Settings` in `src/lib/ipc/types.ts`.
///
/// Every field needs `#[serde(default)]`: a settings file written before a
/// field existed must still parse, or `load` would fall back to defaults and
/// silently reset everything else along with it.
fn default_show_in_menu_bar() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    /// UI language. Backend error sentences follow it too (see `i18n.rs`).
    #[serde(default)]
    pub language: Language,
    /// Show the ModelProbe status icon & quick-probe popover in the system menu bar.
    #[serde(default = "default_show_in_menu_bar")]
    pub show_in_menu_bar: bool,
    /// macOS: drop the Dock icon while the main window is closed, leaving only
    /// the menu bar icon. Only takes effect while `show_in_menu_bar` is on, so
    /// the app always keeps a visible way back.
    #[serde(default)]
    pub hide_dock_icon_when_closed: bool,
    /// Outbound HTTP / HTTPS / SOCKS5 proxy configuration.
    #[serde(default)]
    pub proxy: ProxyConfig,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            language: Language::default(),
            show_in_menu_bar: true,
            hide_dock_icon_when_closed: false,
            proxy: ProxyConfig::default(),
        }
    }
}

pub fn settings_path(data_dir: &Path) -> PathBuf {
    data_dir.join("settings.json")
}

/// Missing or unreadable file yields defaults rather than an error: a corrupt
/// settings file must not brick the app. The parse failure is logged.
pub fn load(data_dir: &Path) -> Settings {
    let path = settings_path(data_dir);
    match std::fs::read_to_string(&path) {
        Ok(raw) => match serde_json::from_str(&raw) {
            Ok(cfg) => cfg,
            Err(e) => {
                tracing::warn!("settings.json could not be parsed ({e}); using defaults");
                Settings::default()
            }
        },
        Err(_) => Settings::default(),
    }
}

pub fn save(data_dir: &Path, cfg: &Settings) -> Result<(), String> {
    let lang = cfg.language;
    std::fs::create_dir_all(data_dir).map_err(|e| t(lang, M::DataDirFailed(&e.to_string())))?;
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| t(lang, M::SettingsSerialiseFailed(&e.to_string())))?;
    let path = settings_path(data_dir);
    let tmp_path = data_dir.join(format!("settings.{}.tmp", uuid::Uuid::new_v4()));

    // Atomic write: create the temp file, fsync, then rename into place so a
    // crash mid-write never corrupts settings.json.
    let write = || -> std::io::Result<()> {
        use std::io::Write;
        let mut options = std::fs::OpenOptions::new();
        options.create_new(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&tmp_path)?;
        file.write_all(json.as_bytes())?;
        file.sync_all()?;
        std::fs::rename(&tmp_path, &path)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        t(lang, M::SettingsWriteFailed(&e.to_string()))
    })
}

/// Applies a `Partial<Settings>` patch.
///
/// A JSON merge rather than an `Option`-per-field struct, which would be a
/// second mirror of `Settings` to keep in sync. Unknown keys are rejected
/// instead of ignored: a frontend typo would otherwise look like a successful
/// save whose value silently never took effect.
pub fn apply_patch(current: &Settings, patch: &serde_json::Value) -> Result<Settings, String> {
    // Validation errors use the incoming language where present, so switching
    // language and hitting an error in the same save reports it consistently.
    let lang = patch
        .get("language")
        .and_then(|v| serde_json::from_value::<Language>(v.clone()).ok())
        .unwrap_or(current.language);

    let patch = patch
        .as_object()
        .ok_or_else(|| t(lang, M::PatchNotObject))?;

    let mut merged = serde_json::to_value(current)
        .map_err(|e| e.to_string())?
        .as_object()
        .cloned()
        .ok_or_else(|| t(lang, M::PatchNotObject))?;

    for (k, v) in patch {
        if !merged.contains_key(k) {
            return Err(t(lang, M::UnknownSetting(k)));
        }
        merged.insert(k.clone(), v.clone());
    }

    let mut next: Settings = serde_json::from_value(serde_json::Value::Object(merged))
        .map_err(|e| t(lang, M::InvalidSettings(&e.to_string())))?;
    next.proxy.url = next.proxy.url.trim().to_string();
    validate_proxy_config(&next.proxy).map_err(|e| t(lang, M::InvalidSettings(&e.to_string())))?;
    Ok(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn en() -> Settings {
        Settings {
            language: Language::En,
            show_in_menu_bar: true,
            hide_dock_icon_when_closed: false,
            proxy: ProxyConfig::default(),
        }
    }

    #[test]
    fn patch_toggles_hide_dock_icon_when_closed() {
        let got = apply_patch(
            &en(),
            &serde_json::json!({ "hideDockIconWhenClosed": true }),
        )
        .unwrap();
        assert!(got.hide_dock_icon_when_closed);
    }

    #[test]
    fn patch_toggles_menu_bar_visibility() {
        let got = apply_patch(&en(), &serde_json::json!({ "showInMenuBar": false })).unwrap();
        assert!(!got.show_in_menu_bar);
    }

    #[test]
    fn patch_updates_and_validates_proxy_settings() {
        let got = apply_patch(
            &en(),
            &serde_json::json!({
                "proxy": {
                    "mode": "custom",
                    "url": "  socks5h://127.0.0.1:7890  ",
                    "bypassLocal": true
                }
            }),
        )
        .unwrap();
        assert_eq!(got.proxy.mode, modelprobe_core::tester::ProxyMode::Custom);
        assert_eq!(got.proxy.url, "socks5h://127.0.0.1:7890");
        assert!(got.proxy.bypass_local);

        let err = apply_patch(
            &en(),
            &serde_json::json!({
                "proxy": {
                    "mode": "custom",
                    "url": "ftp://bad-proxy",
                    "bypassLocal": true
                }
            }),
        )
        .unwrap_err();
        assert!(err.contains("unsupported proxy scheme"), "{err}");
    }

    #[test]
    fn patch_switches_language() {
        let got = apply_patch(&en(), &serde_json::json!({ "language": "zh-CN" })).unwrap();
        assert_eq!(got.language, Language::ZhCn);
    }

    #[test]
    fn unknown_keys_are_rejected_not_ignored() {
        let err = apply_patch(&en(), &serde_json::json!({ "langauge": "en" })).unwrap_err();
        assert!(err.contains("unknown setting"), "{err}");
    }

    #[test]
    fn invalid_values_are_rejected() {
        let err = apply_patch(&en(), &serde_json::json!({ "language": "fr" })).unwrap_err();
        assert!(err.contains("invalid settings"), "{err}");
    }

    #[test]
    fn an_empty_file_object_parses_to_defaults() {
        let cfg: Settings = serde_json::from_str("{}").unwrap();
        assert_eq!(cfg, Settings::default());
    }

    #[cfg(unix)]
    #[test]
    fn settings_round_trip_and_are_owner_only() {
        use std::os::unix::fs::PermissionsExt;

        let dir =
            std::env::temp_dir().join(format!("modelprobe-settings-{}", uuid::Uuid::new_v4()));
        let cfg = en();
        save(&dir, &cfg).unwrap();

        let path = settings_path(&dir);
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        assert_eq!(load(&dir), cfg);

        std::fs::remove_dir_all(dir).unwrap();
    }
}
