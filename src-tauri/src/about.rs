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

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
#[cfg(target_os = "macos")]
use tauri::{LogicalPosition, TitleBarStyle};

pub const ABOUT_LABEL: &str = "about";

const ABOUT_WIDTH: f64 = 420.0;
const ABOUT_HEIGHT: f64 = 560.0;

/// Tracks whether the prewarmed About webview has finished its initial paint.
static ABOUT_LOADED: AtomicBool = AtomicBool::new(false);
/// Set when the user explicitly asks to open the About window; prevents the
/// startup prewarm from popping the window open on launch.
static ABOUT_SHOW_PENDING: AtomicBool = AtomicBool::new(false);

/// Builds the hidden About window once; later calls return the live window.
///
/// The window stays `visible(false)` until its page load finishes, so the
/// first frame the user sees is the painted app background, never the bare
/// webview surface.
fn ensure_about_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    if let Some(win) = app.get_webview_window(ABOUT_LABEL) {
        return Ok(win);
    }

    ABOUT_LOADED.store(false, Ordering::Release);

    let builder = WebviewWindowBuilder::new(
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
            ABOUT_LOADED.store(true, Ordering::Release);
            if ABOUT_SHOW_PENDING.swap(false, Ordering::AcqRel) {
                let _ = webview.show();
                let _ = webview.set_focus();
            }
        }
    });

    // Same overlay titlebar treatment as the main window: the traffic
    // lights float over the page instead of a native titlebar strip.
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LogicalPosition::new(18.0, 20.0));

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
///
/// If the prewarmed webview has already finished loading, shows it immediately;
/// otherwise defers showing until `PageLoadEvent::Finished` so there is no white flash.
pub fn show_about(app: &AppHandle) {
    ABOUT_SHOW_PENDING.store(true, Ordering::Release);
    match ensure_about_window(app) {
        Ok(win) => {
            if ABOUT_LOADED.load(Ordering::Acquire)
                && ABOUT_SHOW_PENDING.swap(false, Ordering::AcqRel)
            {
                let _ = win.show();
                let _ = win.set_focus();
            }
        }
        Err(error) => {
            ABOUT_SHOW_PENDING.store(false, Ordering::Release);
            tracing::warn!(error = %error, "could not create the about window");
        }
    }
}
