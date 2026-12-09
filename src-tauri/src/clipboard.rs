//! Thread-safe, low-overhead system clipboard access.
//!
//! On macOS, `arboard::Clipboard` wraps AppKit's process-wide singleton
//! `[NSPasteboard generalPasteboard]`. `NSPasteboard` is not thread-safe
//! (`!Send + !Sync` in `objc2-app-kit`): accessing `[pasteboard pasteboardItems]`
//! from Tokio blocking worker threads races both across concurrent IPC calls
//! and against AppKit/WebKit's own main-thread pasteboard updates, causing
//! use-after-free crashes in `objc_autoreleasePoolPop`.
//!
//! All macOS clipboard operations are dispatched onto the AppKit main thread via
//! `AppHandle::run_on_main_thread` and serialized behind an async mutex. For
//! background peek checks, macOS reads `[NSPasteboard generalPasteboard].changeCount`
//! (a single integer register read) first and short-circuits with zero string
//! allocation whenever the pasteboard has not changed.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use modelprobe_core::tester::{peek_clipboard_text, TesterClipboardPeek};
use modelprobe_core::Language;
use tauri::AppHandle;

#[cfg(target_os = "macos")]
const MAIN_THREAD_CLIPBOARD_TIMEOUT: Duration = Duration::from_millis(1500);
const PEEK_COALESCE_TTL: Duration = Duration::from_millis(200);

static CLIPBOARD_IO_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static RECENT_PEEK_CACHE: Mutex<Option<CachedClipboardPeek>> = Mutex::new(None);

#[cfg(not(target_os = "macos"))]
static WORKER_CLIPBOARD_LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone)]
struct CachedClipboardPeek {
    checked_at: Instant,
    #[cfg(target_os = "macos")]
    change_count: Option<isize>,
    #[cfg(not(target_os = "macos"))]
    text_hash: Option<u64>,
    peek: TesterClipboardPeek,
}

fn empty_peek() -> TesterClipboardPeek {
    TesterClipboardPeek {
        detected: false,
        host: None,
        key_count: 0,
        vendor_hint: None,
        protocol_hint: None,
    }
}

fn invalidate_peek_cache() {
    if let Ok(mut guard) = RECENT_PEEK_CACHE.lock() {
        *guard = None;
    }
}

fn read_arboard_sync() -> Result<Option<String>, arboard::Error> {
    let mut clipboard = arboard::Clipboard::new()?;
    match clipboard.get_text() {
        Ok(text) if !text.is_empty() => Ok(Some(text)),
        Ok(_) | Err(arboard::Error::ContentNotAvailable) => Ok(None),
        Err(err) => Err(err),
    }
}

fn write_arboard_sync(text: String) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard.set_text(text).map_err(|e| e.to_string())
}

#[cfg(target_os = "macos")]
fn macos_pasteboard_change_count() -> isize {
    // SAFETY: Always invoked on the AppKit main thread inside `run_on_main_thread`.
    objc2_app_kit::NSPasteboard::generalPasteboard().changeCount()
}

#[cfg(target_os = "macos")]
async fn run_clipboard_on_main_thread<T, F>(app: &AppHandle, f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> T + Send + 'static,
{
    let (tx, rx) = tokio::sync::oneshot::channel::<T>();
    app.run_on_main_thread(move || {
        let out = f();
        let _ = tx.send(out);
    })
    .map_err(|e| e.to_string())?;

    tokio::time::timeout(MAIN_THREAD_CLIPBOARD_TIMEOUT, rx)
        .await
        .map_err(|_| "clipboard main-thread dispatch timed out".to_string())?
        .map_err(|_| "clipboard main-thread task cancelled".to_string())
}

/// Fast, zero-copy-when-unchanged clipboard peek for UI banners.
pub(crate) async fn peek_clipboard(app: &AppHandle) -> TesterClipboardPeek {
    let _guard = CLIPBOARD_IO_LOCK.lock().await;

    let cached_snapshot = RECENT_PEEK_CACHE.lock().ok().and_then(|g| g.clone());
    if let Some(ref cached) = cached_snapshot {
        if cached.checked_at.elapsed() < PEEK_COALESCE_TTL {
            return cached.peek.clone();
        }
    }

    #[cfg(target_os = "macos")]
    {
        let prev_change_count = cached_snapshot.as_ref().and_then(|c| c.change_count);
        enum MacPeekRead {
            Unchanged(isize),
            Changed(isize, Option<String>),
        }

        let read_res = run_clipboard_on_main_thread(app, move || {
            let current_count = macos_pasteboard_change_count();
            if prev_change_count == Some(current_count) {
                return MacPeekRead::Unchanged(current_count);
            }
            let text = read_arboard_sync().ok().flatten();
            MacPeekRead::Changed(current_count, text)
        })
        .await;

        match read_res {
            Ok(MacPeekRead::Unchanged(count)) => {
                if let Some(mut cached) = cached_snapshot {
                    cached.checked_at = Instant::now();
                    cached.change_count = Some(count);
                    let out = cached.peek.clone();
                    if let Ok(mut slot) = RECENT_PEEK_CACHE.lock() {
                        *slot = Some(cached);
                    }
                    return out;
                }
                empty_peek()
            }
            Ok(MacPeekRead::Changed(count, maybe_text)) => {
                let peek = match maybe_text {
                    Some(text) => tokio::task::spawn_blocking(move || peek_clipboard_text(&text))
                        .await
                        .unwrap_or_else(|_| empty_peek()),
                    None => empty_peek(),
                };
                if let Ok(mut slot) = RECENT_PEEK_CACHE.lock() {
                    *slot = Some(CachedClipboardPeek {
                        checked_at: Instant::now(),
                        change_count: Some(count),
                        peek: peek.clone(),
                    });
                }
                peek
            }
            Err(_) => empty_peek(),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        use std::hash::{DefaultHasher, Hash, Hasher};
        let _ = app;
        let prev = cached_snapshot;
        tokio::task::spawn_blocking(move || {
            let maybe_text = {
                let _sync_guard = WORKER_CLIPBOARD_LOCK
                    .lock()
                    .unwrap_or_else(|p| p.into_inner());
                read_arboard_sync().ok().flatten()
            };
            let Some(text) = maybe_text else {
                let out = empty_peek();
                if let Ok(mut slot) = RECENT_PEEK_CACHE.lock() {
                    *slot = Some(CachedClipboardPeek {
                        checked_at: Instant::now(),
                        text_hash: Some(0),
                        peek: out.clone(),
                    });
                }
                return out;
            };

            let mut hasher = DefaultHasher::new();
            text.hash(&mut hasher);
            let h = hasher.finish();
            if let Some(c) = prev {
                if c.text_hash == Some(h) {
                    if let Ok(mut slot) = RECENT_PEEK_CACHE.lock() {
                        *slot = Some(CachedClipboardPeek {
                            checked_at: Instant::now(),
                            text_hash: Some(h),
                            peek: c.peek.clone(),
                        });
                    }
                    return c.peek;
                }
            }

            let peek = peek_clipboard_text(&text);
            if let Ok(mut slot) = RECENT_PEEK_CACHE.lock() {
                *slot = Some(CachedClipboardPeek {
                    checked_at: Instant::now(),
                    text_hash: Some(h),
                    peek: peek.clone(),
                });
            }
            peek
        })
        .await
        .unwrap_or_else(|_| empty_peek())
    }
}

/// Reads full plain text from the system clipboard on explicit user consume action.
pub(crate) async fn read_clipboard_text_fresh(app: &AppHandle) -> Option<String> {
    let _guard = CLIPBOARD_IO_LOCK.lock().await;

    #[cfg(target_os = "macos")]
    {
        match run_clipboard_on_main_thread(app, read_arboard_sync).await {
            Ok(Ok(value)) => value,
            Ok(Err(_)) | Err(_) => tokio::task::spawn_blocking(read_pbpaste_fallback)
                .await
                .ok()
                .flatten(),
        }
    }

    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
        tokio::task::spawn_blocking(|| {
            let _sync_guard = WORKER_CLIPBOARD_LOCK
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            read_arboard_sync().ok().flatten()
        })
        .await
        .ok()
        .flatten()
    }
}

#[cfg(target_os = "macos")]
fn read_pbpaste_fallback() -> Option<String> {
    let output = std::process::Command::new("pbpaste").output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8(output.stdout).ok()?;
    (!text.is_empty()).then_some(text)
}

/// Writes plain text to the system clipboard safely (main thread on macOS,
/// serialized blocking worker on Windows/Linux).
pub(crate) async fn write_clipboard_text(
    app: &AppHandle,
    lang: Language,
    text: String,
) -> Result<(), String> {
    let _guard = CLIPBOARD_IO_LOCK.lock().await;
    invalidate_peek_cache();

    #[cfg(target_os = "macos")]
    let raw_res = run_clipboard_on_main_thread(app, move || write_arboard_sync(text))
        .await
        .and_then(|inner| inner);

    #[cfg(not(target_os = "macos"))]
    let raw_res = {
        let _ = app;
        tokio::task::spawn_blocking(move || {
            let _sync_guard = WORKER_CLIPBOARD_LOCK
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            write_arboard_sync(text)
        })
        .await
        .map_err(|e| e.to_string())
        .and_then(|inner| inner)
    };

    raw_res.map_err(|e| crate::i18n::t(lang, crate::i18n::M::ClipboardFailed(&e)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalidate_peek_cache_clears_cached_snapshot() {
        {
            let mut guard = RECENT_PEEK_CACHE.lock().unwrap();
            *guard = Some(CachedClipboardPeek {
                checked_at: Instant::now(),
                #[cfg(target_os = "macos")]
                change_count: Some(42),
                #[cfg(not(target_os = "macos"))]
                text_hash: Some(42),
                peek: empty_peek(),
            });
        }
        invalidate_peek_cache();
        assert!(RECENT_PEEK_CACHE.lock().unwrap().is_none());
    }
}
