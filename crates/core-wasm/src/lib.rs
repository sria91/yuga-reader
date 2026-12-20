//! WASM bindings over `yuga-core`, consumed by the web `PlatformAdapter`.
//! Build with: `wasm-pack build crates/core-wasm --target web`

use wasm_bindgen::prelude::*;

#[wasm_bindgen(js_name = contentHash)]
pub fn content_hash(bytes: &[u8]) -> String {
    yuga_core::content_hash(bytes)
}

/// Returns `null` if the bytes are a valid EPUB container, otherwise an error message.
#[wasm_bindgen(js_name = verifyEpubContainer)]
pub fn verify_epub_container(bytes: &[u8]) -> Option<String> {
    yuga_core::verify_epub_container(bytes)
        .err()
        .map(|e| e.to_string())
}

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    yuga_core::VERSION.to_string()
}
