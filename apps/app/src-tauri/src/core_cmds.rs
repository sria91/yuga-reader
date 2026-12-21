//! `CoreApi` for the native adapter: yuga-core over IPC.

use serde::Serialize;
use tauri::ipc::{Request, Response};

use crate::error::CommandResult;
use crate::ipc::body_bytes;

/// Mirrors `BookInspection` in apps/app/src/platform/types.ts.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookInspection {
    content_hash: String,
    metadata: yuga_core::BookMetadata,
}

/// `invoke('core_inspect', bytes)`
#[tauri::command]
pub fn core_inspect(request: Request<'_>) -> CommandResult<BookInspection> {
    let bytes = body_bytes(&request)?;
    Ok(BookInspection {
        metadata: yuga_core::read_metadata(&bytes)?,
        content_hash: yuga_core::content_hash(&bytes),
    })
}

/// `invoke('core_extract_cover', bytes)`. Empty response = no cover.
#[tauri::command]
pub fn core_extract_cover(request: Request<'_>) -> CommandResult<Response> {
    let bytes = body_bytes(&request)?;
    let cover = yuga_core::Epub::open(&bytes)?.cover()?;
    Ok(Response::new(cover.map(|c| c.bytes).unwrap_or_default()))
}

/// `invoke('core_thumbnail', imageBytes)`: a JPEG library-grid thumbnail.
#[tauri::command]
pub fn core_thumbnail(request: Request<'_>) -> CommandResult<Response> {
    let bytes = body_bytes(&request)?;
    Ok(Response::new(yuga_core::thumbnail(&bytes)?))
}
