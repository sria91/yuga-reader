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

impl<R: Runtime> Clone for TextServices<R> {
    fn clone(&self) -> Self {
        Self(self.0.clone())
    }
}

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

#[derive(Serialize)]
struct SpeakArgs<'a> {
    text: &'a str,
    lang: Option<&'a str>,
    rate: f64,
}

#[derive(Deserialize)]
struct Spoken {
    finished: bool,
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

    /// iOS reads aloud with the webview's speech: this is for Android.
    pub fn speak(&self, text: &str, lang: Option<&str>, rate: f64) -> Result<bool> {
        self.0
            .run_mobile_plugin::<Spoken>("speak", SpeakArgs { text, lang, rate })
            .map(|s| s.finished)
            .map_err(|e| Error::Platform(e.to_string()))
    }

    pub fn stop_speaking(&self) -> Result<()> {
        self.0
            .run_mobile_plugin::<serde::de::IgnoredAny>("stopSpeaking", ())
            .map(|_| ())
            .map_err(|e| Error::Platform(e.to_string()))
    }
}
