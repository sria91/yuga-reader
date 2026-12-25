//! Hands a file the app made (an annotations export) to the reader.
//!
//! `save` takes the file's name, type and bytes (base64, so it crosses the
//! same way on every platform; exports are small):
//!
//! - desktop: a Save dialog, then writes the file where it says;
//! - iOS and Android: writes it to `<app cache>/exports/` and opens the
//!   share sheet, from which it can be saved to Files, sent, or opened in
//!   another app (`ios/`, `android/`).
//!
//! It answers false if the reader cancels.

use base64::Engine;
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Runtime};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop;
#[cfg(any(target_os = "android", target_os = "ios"))]
#[cfg_attr(target_os = "ios", allow(unsafe_code))] // ios_plugin_binding! (mobile.rs)
mod mobile;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
use desktop::Exporter;
#[cfg(any(target_os = "android", target_os = "ios"))]
use mobile::Exporter;

/// Larger files are refused: an export of every annotation is far smaller.
pub const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("Not a file name: `{0}`")]
    Name(String),
    #[error("The file's contents are not base64")]
    Encoding,
    #[error("The file is too large to export")]
    TooLarge,
    #[error("{0}")]
    Platform(String),
}

impl serde::Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

/// The name, made fit for any file system: no folders, nothing reserved,
/// at most 120 characters; `Name` if nothing is left.
pub fn safe_name(name: &str) -> Result<String> {
    let cleaned: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    let trimmed = cleaned.trim_matches(|c: char| c == '.' || c.is_whitespace());
    let short: String = trimmed.chars().take(120).collect();
    // Keep the extension when cutting a long name.
    let short = match (trimmed.chars().count() > 120, trimmed.rsplit_once('.')) {
        (true, Some((_, ext))) if ext.len() <= 8 => {
            let stem: String = trimmed
                .chars()
                .take(120 - ext.chars().count() - 1)
                .collect();
            format!("{}.{ext}", stem.trim_end())
        }
        _ => short,
    };
    if short.is_empty() {
        Err(Error::Name(name.into()))
    } else {
        Ok(short)
    }
}

fn decode(data: &str) -> Result<Vec<u8>> {
    // Base64 is 4/3 the size: check before decoding.
    if data.len() / 4 * 3 > MAX_EXPORT_BYTES {
        return Err(Error::TooLarge);
    }
    base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| Error::Encoding)
}

#[tauri::command]
async fn save<R: Runtime>(
    _app: AppHandle<R>,
    state: tauri::State<'_, Exporter<R>>,
    name: String,
    mime: String,
    data: String,
) -> Result<bool> {
    let name = safe_name(&name)?;
    let bytes = decode(&data)?;
    // The dialog, or the share sheet, waits for the reader: not on the async runtime's threads.
    let exporter = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || exporter.save(&name, &mime, &bytes))
        .await
        .map_err(|e| Error::Platform(e.to_string()))?
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::<R>::new("export")
        .invoke_handler(tauri::generate_handler![save])
        .setup(|app, api| {
            use tauri::Manager;
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let _ = api;
                app.manage(Exporter::new(app.clone()));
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
    fn names_lose_folders_and_reserved_characters() {
        assert_eq!(safe_name("Emma.md").unwrap(), "Emma.md");
        assert_eq!(safe_name("../../etc/passwd").unwrap(), "-..-etc-passwd");
        assert_eq!(
            safe_name("Who? Me: \"A\" <b>|c\\d*.json").unwrap(),
            "Who- Me- -A- -b--c-d-.json"
        );
        assert_eq!(safe_name("  .hidden. ").unwrap(), "hidden");
        assert_eq!(safe_name("tab\there.md").unwrap(), "tab-here.md");
        assert!(matches!(safe_name(" .. "), Err(Error::Name(_))));
    }

    #[test]
    fn long_names_keep_their_extension() {
        let name = format!("{}.md", "é".repeat(200));
        let safe = safe_name(&name).unwrap();
        assert_eq!(safe.chars().count(), 120);
        assert!(safe.ends_with(".md"));
    }

    #[test]
    fn decodes_base64_and_refuses_other_text() {
        assert_eq!(decode("aGVsbG8=").unwrap(), b"hello");
        assert!(matches!(decode("not base64!"), Err(Error::Encoding)));
    }
}
