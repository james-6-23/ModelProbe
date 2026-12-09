//! The standalone "About ModelProbe" window.
//!
//! Replaces the bare native standard about panel (icon plus one duplicated
//! version string) with a small fixed-size webview that speaks the same
//! design language as the main app: brand mark, version, project links and
//! the copyright line. Opened from the app menu on macOS and the Help menu
//! elsewhere.
//!
//! Lifecycle is tuned for speed: the window is pre-built (hidden) at startup
//! so the first open costs nothing, it only becomes visible once the page
//! has painted (no white flash), and closing hides it instead of destroying
//! it so every reopen is instant.

use tauri::webview::PageLoadEvent;
use tauri::{
    AppHandle, LogicalPosition, Manager, TitleBarStyle, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

pub const ABOUT_LABEL: &str = "about";

const ABOUT_WIDTH: f64 = 420.0;
const ABOUT_HEIGHT: f64 = 560.0;

/// Builds the hidden About window once; later calls return the live window.
///
/// The window stays `visible(false)` until its page load finishes, so the
/// first frame the user sees is the painted app background, never the bare
/// webview surface.
fn ensure_about_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(win) = app.get_webview_window(ABOUT_LABEL) {
        return Ok(win);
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
    .visible(false)
    .on_page_load(|webview, event| {
        if matches!(event.event(), PageLoadEvent::Finished) {
            let _ = webview.show();
            let _ = webview.set_focus();
        }
    });

    #[cfg(target_os = "macos")]
    {
        // Same overlay titlebar treatment as the main window: the traffic
        // lights float over the page instead of a native titlebar strip.
        builder = builder
            .title_bar_style(TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(LogicalPosition::new(18.0, 20.0));
    }

    builder.build()
}

/// Builds the About window at startup (hidden), so the first "About" click
/// has no window-creation or page-load cost at all.
pub fn prewarm(app: &AppHandle) {
    match ensure_about_window(app) {
        Ok(_) => tracing::debug!("about window prewarmed"),
        Err(error) => tracing::warn!(error = %error, "could not prewarm the about window"),
    }
}

/// Shows (or re-focuses) the About window, building it if needed.
pub fn show_about(app: &AppHandle) {
    match ensure_about_window(app) {
        Ok(win) => {
            let _ = win.show();
            let _ = win.set_focus();
        }
        Err(error) => tracing::warn!(error = %error, "could not create the about window"),
    }
}
