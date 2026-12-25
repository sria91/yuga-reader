//! iOS and Android: the file is written to `<app cache>/exports/`, which
//! is emptied first, and the native plugin (`ios/`, `android/`) opens the
//! share sheet for it.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Manager, Runtime};

use crate::{Error, Result};

// The Swift entry point, declared as an `extern` fn: the reason this module
// allows unsafe code on iOS (see `mod mobile` in lib.rs).
#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_export);

pub struct Exporter<R: Runtime> {
    handle: PluginHandle<R>,
    app: AppHandle<R>,
}

impl<R: Runtime> Clone for Exporter<R> {
    fn clone(&self) -> Self {
        Self {
            handle: self.handle.clone(),
            app: self.app.clone(),
        }
    }
}

pub fn init<R: Runtime, C: DeserializeOwned>(
    app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> std::result::Result<Exporter<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("dev.yuga.export", "ExportPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_export)?;
    Ok(Exporter {
        handle,
        app: app.clone(),
    })
}

#[derive(Serialize)]
struct ShareArgs<'a> {
    path: String,
    mime: &'a str,
}

#[derive(Deserialize)]
struct Shared {
    shared: bool,
}

impl<R: Runtime> Exporter<R> {
    pub fn save(&self, name: &str, mime: &str, bytes: &[u8]) -> Result<bool> {
        let dir = self
            .app
            .path()
            .app_cache_dir()
            .map_err(|e| Error::Platform(e.to_string()))?
            .join("exports");
        // Only the file being shared: earlier ones were shared already.
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir)?;
        let path = dir.join(name);
        std::fs::write(&path, bytes)?;
        self.handle
            .run_mobile_plugin::<Shared>(
                "share",
                ShareArgs {
                    path: path.to_string_lossy().into_owned(),
                    mime,
                },
            )
            .map(|s| s.shared)
            .map_err(|e| Error::Platform(e.to_string()))
    }
}
