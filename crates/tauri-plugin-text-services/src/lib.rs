//! The system's dictionary and translator, for text selected in a book.
//!
//! Each command answers whether the system took the text. When it didn't (no
//! such service on this platform, or no app for it), the app falls back to an
//! online dictionary or translator; see `lookUp` in apps/app/src/platform.
//!
//! - macOS: Look up opens the Dictionary app (`dict://`); no translator.
//! - iOS: the system's definition sheet, and its Translate sheet (iOS 17.4+).
//! - Android: a dictionary app among those that take selected text
//!   (`PROCESS_TEXT`) for Look up, and a translator app for Translate.
//! - Windows and Linux: neither.
//!
//! `speak` and `stop_speaking` read text aloud with Android's speech engine,
//! whose webview has no Web Speech API. Elsewhere the app uses the webview's.

use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop;
#[cfg(any(target_os = "android", target_os = "ios"))]
#[cfg_attr(target_os = "ios", allow(unsafe_code))] // ios_plugin_binding! (mobile.rs)
mod mobile;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use desktop::TextServices;
#[cfg(any(target_os = "android", target_os = "ios"))]
use mobile::TextServices;

/// Longer text is refused: no dictionary or translator wants a chapter.
pub const MAX_TEXT_CHARS: usize = 5_000;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("There is no text to look up")]
    Empty,
    #[error("The text is too long")]
    TooLong,
    #[error("{0}")]
    Platform(String),
}

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The text, trimmed, if it is fit to hand to the system.
fn checked(text: &str) -> Result<&str> {
    let text = text.trim();
    if text.is_empty() {
        Err(Error::Empty)
    } else if text.chars().count() > MAX_TEXT_CHARS {
        Err(Error::TooLong)
    } else {
        Ok(text)
    }
}

#[tauri::command]
async fn look_up<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, TextServices<R>>,
    text: String,
) -> Result<bool> {
    state.look_up(checked(&text)?)
}

/// Speaks the text; answers once it has been spoken (true) or was stopped (false).
#[tauri::command]
async fn speak<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, TextServices<R>>,
    text: String,
    lang: Option<String>,
    rate: f64,
) -> Result<bool> {
    checked(&text)?;
    if !(0.25..=4.0).contains(&rate) {
        return Err(Error::Platform(format!("Not a speech rate: {rate}")));
    }
    // It waits as long as the speech lasts: not on the async runtime's threads.
    let services = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || services.speak(text.trim(), lang.as_deref(), rate))
        .await
        .map_err(|e| Error::Platform(e.to_string()))?
}

#[tauri::command]
async fn stop_speaking<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, TextServices<R>>,
) -> Result<()> {
    state.stop_speaking()
}

#[tauri::command]
async fn translate<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, TextServices<R>>,
    text: String,
) -> Result<bool> {
    state.translate(checked(&text)?)
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::<R>::new("text-services")
        .invoke_handler(tauri::generate_handler![
            look_up,
            translate,
            speak,
            stop_speaking
        ])
        .setup(|app, api| {
            use tauri::Manager;
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let _ = api;
                app.manage(TextServices::<R>::new());
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            app.manage(mobile::init(app, api)?);
            Ok(())
        })
        .build()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trims_and_refuses_empty_or_long_text() {
        assert_eq!(checked("  rich \n").unwrap(), "rich");
        assert!(matches!(checked(" \t"), Err(Error::Empty)));
        assert!(matches!(
            checked(&"é".repeat(MAX_TEXT_CHARS + 1)),
            Err(Error::TooLong)
        ));
        assert!(checked(&"é".repeat(MAX_TEXT_CHARS)).is_ok());
    }
}
