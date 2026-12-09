//! The standalone "About ModelProbe" window.
//!
//! Replaces the bare native standard about panel (icon plus one duplicated
//! version string) with a small fixed-size webview that speaks the same
//! design language as the main app: brand mark, version, project links and
//! the copyright line. Opened from the app menu on macOS and the Help menu
//! elsewhere; closing it just destroys the window, like a panel.

use tauri::{
    AppHandle, LogicalPosition, Manager, TitleBarStyle, WebviewUrl, WebviewWindowBuilder,
};

pub const ABOUT_LABEL: &str = "about";

const ABOUT_WIDTH: f64 = 420.0;
const ABOUT_HEIGHT: f64 = 560.0;

/// Shows (or re-focuses) the About window, building it on first use.
pub fn show_about(app: &AppHandle) {
    if let Some(win) = app.get_webview_window(ABOUT_LABEL) {
        let _ = win.show();
        let _ = win.set_focus();
        return;
    }

    let mut builder = WebviewWindowBuilder::new(
        app,
        ABOUT_LABEL,
        WebviewUrl::App("index.html?window=about".into()),
    )
    .title("About ModelProbe")
    .inner_size(ABOUT_WIDTH, ABOUT_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .shadow(true)
    .center()
    .visible(false);

    #[cfg(target_os = "macos")]
    {
        // Same overlay titlebar treatment as the main window: the traffic
        // lights float over the page instead of a native titlebar strip.
        builder = builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(18.0, 20.0));
    }

    match builder.build() {
        Ok(win) => {
            let _ = win.show();
            let _ = win.set_focus();
        }
        Err(error) => tracing::warn!(error = %error, "could not create the about window"),
    }
}