//! Desktop: the Dictionary app on macOS; nothing on Windows or Linux.

use std::marker::PhantomData;

use tauri::Runtime;

use crate::Result;

pub struct TextServices<R: Runtime>(PhantomData<fn() -> R>);

impl<R: Runtime> Clone for TextServices<R> {
    fn clone(&self) -> Self {
        Self(PhantomData)
    }
}

impl<R: Runtime> TextServices<R> {
    pub fn new() -> Self {
        Self(PhantomData)
    }

    #[cfg(target_os = "macos")]
    pub fn look_up(&self, text: &str) -> Result<bool> {
        let url = format!("dict://{}", percent_encode(text));
        let status = std::process::Command::new("/usr/bin/open")
            .arg(url)
            .status()
            .map_err(|e| crate::Error::Platform(e.to_string()))?;
        Ok(status.success())
    }

    #[cfg(not(target_os = "macos"))]
    pub fn look_up(&self, _text: &str) -> Result<bool> {
        Ok(false)
    }

    /// The webview reads aloud here (the Web Speech API).
    pub fn speak(&self, _text: &str, _lang: Option<&str>, _rate: f64) -> Result<bool> {
        Err(crate::Error::Platform(
            "Reading aloud uses the webview's speech here".into(),
        ))
    }

    pub fn stop_speaking(&self) -> Result<()> {
        Ok(())
    }

    /// macOS's translator is for its own apps' views only.
    pub fn translate(&self, _text: &str) -> Result<bool> {
        Ok(false)
    }
}

/// Every byte but unreserved ones (RFC 3986) as `%XX`, so the text stays one URL part.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn percent_encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len() * 3);
    for b in text.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_all_but_unreserved_bytes() {
        assert_eq!(percent_encode("rich"), "rich");
        assert_eq!(percent_encode("well-to-do man"), "well-to-do%20man");
        assert_eq!(percent_encode("a/b?c&d#e"), "a%2Fb%3Fc%26d%23e");
        assert_eq!(percent_encode("café"), "caf%C3%A9");
        assert_eq!(percent_encode("--x; rm -rf"), "--x%3B%20rm%20-rf");
    }
}
