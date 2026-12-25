//! iOS and Android: the native plugins (`ios/`, `android/`) present the
//! system's sheets or start the apps for the text.

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

use crate::{Error, Result};

// The Swift entry point, declared as an `extern` fn: the reason this module
// allows unsafe code on iOS (see `mod mobile` in lib.rs).
#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_text_services);

pub struct TextServices<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> std::result::Result<TextServices<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("dev.yuga.textservices", "TextServicesPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_text_services)?;
    Ok(TextServices(handle))
}

#[derive(Deserialize)]
struct Handled {
    handled: bool,
}

#[derive(Serialize)]
struct TextArgs<'a> {
    text: &'a str,
}

impl<R: Runtime> TextServices<R> {
    fn call(&self, command: &str, text: &str) -> Result<bool> {
        self.0
            .run_mobile_plugin::<Handled>(command, TextArgs { text })
            .map(|h| h.handled)
            .map_err(|e| Error::Platform(e.to_string()))
    }

    pub fn look_up(&self, text: &str) -> Result<bool> {
        self.call("lookUp", text)
    }

    pub fn translate(&self, text: &str) -> Result<bool> {
        self.call("translate", text)
    }
}
