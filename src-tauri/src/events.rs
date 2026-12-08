//! Observers bridging `modelprobe-core` callbacks to Tauri events.

use std::sync::Arc;

use modelprobe_core::tester::{ProbeProgressObserver, TesterProbeProgress};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};

pub const EV_SETTINGS_UPDATED: &str = "settings:updated";
pub const EV_UI_NAVIGATE: &str = "ui:navigate";
pub const EV_TRAY_POPOVER_SHOWN: &str = "tray:shown";
pub const EVENT_TESTER_PROBE_PROGRESS: &str = "tester:probe-progress";

#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UiNavigatePayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub screen: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub action: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_run_id: Option<String>,
}

/// Emits `tester:probe-progress` to the `main` window for each model probe
/// start (`running`) and completion (`done`).
pub struct EmitTesterProbeProgressObserver {
    app: AppHandle,
}

impl EmitTesterProbeProgressObserver {
    pub fn new(app: AppHandle) -> Arc<Self> {
        Arc::new(Self { app })
    }
}

impl ProbeProgressObserver for EmitTesterProbeProgressObserver {
    fn on_progress(&self, progress: TesterProbeProgress) {
        let _ = self
            .app
            .emit_to("main", EVENT_TESTER_PROBE_PROGRESS, &progress);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ui_navigate_payload_omits_absent_fields() {
        let full = UiNavigatePayload {
            screen: Some("lab".into()),
            action: Some("consumeClipboard".into()),
            ..Default::default()
        };
        let value = serde_json::to_value(&full).unwrap();
        assert_eq!(value["screen"], "lab");
        assert_eq!(value["action"], "consumeClipboard");

        let minimal = UiNavigatePayload {
            screen: Some("settings".into()),
            ..Default::default()
        };
        let min_value = serde_json::to_value(&minimal).unwrap();
        assert!(min_value.get("action").is_none());

        let decoded: UiNavigatePayload = serde_json::from_str(r#"{"screen":"history"}"#).unwrap();
        assert_eq!(decoded.screen.as_deref(), Some("history"));
        assert!(decoded.action.is_none());
    }
}
