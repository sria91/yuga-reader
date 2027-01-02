//! WASM bindings over `yuga-core`, consumed by the web `PlatformAdapter`.
//! Built for the web by `pnpm --filter @yuga/core-wasm build` (packages/core-wasm).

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

/// Reads an EPUB's OPF or a PDF's details. Resolves to a `BookMetadata` object
/// (camelCase keys); throws the error message if the book cannot be read.
#[wasm_bindgen(js_name = readMetadata)]
pub fn read_metadata(bytes: &[u8]) -> Result<JsValue, JsError> {
    let metadata = yuga_core::read_metadata(bytes).map_err(|e| JsError::new(&e.to_string()))?;
    serde_wasm_bindgen::to_value(&metadata).map_err(|e| JsError::new(&e.to_string()))
}

/// Returns the cover image bytes, or `undefined` if the book has none (a PDF never
/// has one here: the app renders its first page). The media type is in
/// `readMetadata(bytes).cover.mediaType`.
#[wasm_bindgen(js_name = extractCover)]
pub fn extract_cover(bytes: &[u8]) -> Result<Option<Vec<u8>>, JsError> {
    let mut book = yuga_core::Book::open(bytes).map_err(|e| JsError::new(&e.to_string()))?;
    let cover = book.cover().map_err(|e| JsError::new(&e.to_string()))?;
    Ok(cover.map(|c| c.bytes))
}

/// A JPEG library-grid thumbnail of a cover image (JPEG, PNG, GIF or WebP);
/// throws the error message if the image cannot be decoded.
#[wasm_bindgen]
pub fn thumbnail(image: &[u8]) -> Result<Vec<u8>, JsError> {
    yuga_core::thumbnail(image).map_err(|e| JsError::new(&e.to_string()))
}

#[wasm_bindgen(js_name = coreVersion)]
pub fn core_version() -> String {
    yuga_core::VERSION.to_string()
}
