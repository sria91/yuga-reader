//! A library scan's work on one book, done here in one call.
//!
//! Through the webview, a scan sent each book's bytes across three times: read,
//! then inspected, then its cover extracted. Android's webview can't hand the
//! app a request body, so there every byte crosses as a number in JSON, a few
//! seconds a book. Here the bytes stay in Rust: only the details and a small
//! cover image go back.

use serde::Serialize;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_library_folder::LibraryFolder;

use crate::error::{CommandError, CommandResult};

/// Mirrors `SourceInspection` in apps/app/src/platform/types.ts.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceInspection {
    content_hash: String,
    metadata: yuga_core::BookMetadata,
    cover: Option<CoverImage>,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CoverImage {
    bytes: Vec<u8>,
    /// A library-grid JPEG; otherwise the book's own image, which the core
    /// could not decode (an SVG, say).
    thumbnail: bool,
}

/// `invoke('library_inspect', { fileRef })`: a book of the library folder,
/// read, hashed, parsed, and its cover thumbnailed.
#[tauri::command]
pub async fn library_inspect(
    app: AppHandle<Wry>,
    file_ref: String,
) -> CommandResult<SourceInspection> {
    // Reading can wait on the platform (Android copies the file first), and
    // the rest is work for the processor: off the async runtime's threads.
    tauri::async_runtime::spawn_blocking(move || {
        let bytes = app
            .state::<LibraryFolder<Wry>>()
            .read_for_scan(&file_ref)
            .map_err(|e| CommandError::Invalid(e.to_string()))?;
        inspect(&bytes)
    })
    .await
    .map_err(|e| CommandError::Invalid(e.to_string()))?
}

/// `invoke('library_cancel_scan_reads')`: the scan was stopped, so the books
/// it is still waiting for (a cloud drive downloading them) are given up.
#[tauri::command]
pub async fn library_cancel_scan_reads(app: AppHandle<Wry>) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || {
        app.state::<LibraryFolder<Wry>>()
            .cancel_scan_reads()
            .map_err(|e| CommandError::Invalid(e.to_string()))
    })
    .await
    .map_err(|e| CommandError::Invalid(e.to_string()))?
}

fn inspect(bytes: &[u8]) -> CommandResult<SourceInspection> {
    let mut book = yuga_core::Book::open(bytes)?;
    // A broken cover never keeps a book out of the library. A PDF has none
    // here: the app renders its first page.
    let cover = book
        .cover()
        .ok()
        .flatten()
        .map(|cover| match yuga_core::thumbnail(&cover.bytes) {
            Ok(bytes) => CoverImage {
                bytes,
                thumbnail: true,
            },
            Err(_) => CoverImage {
                bytes: cover.bytes,
                thumbnail: false,
            },
        });
    Ok(SourceInspection {
        content_hash: yuga_core::content_hash(bytes),
        metadata: book.into_metadata(),
        cover,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inspects_a_book_and_thumbnails_its_cover() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/test-corpus/core/synthetic-epub3.epub"
        ))
        .unwrap();
        let inspection = inspect(&bytes).unwrap();
        assert_eq!(inspection.content_hash, yuga_core::content_hash(&bytes));
        assert_eq!(
            inspection.metadata,
            yuga_core::read_metadata(&bytes).unwrap()
        );
        let cover = inspection.cover.expect("the book has a cover");
        assert!(cover.thumbnail);
        assert_eq!(&cover.bytes[..3], &[0xff, 0xd8, 0xff], "a JPEG");
    }

    #[test]
    fn inspects_a_pdf_without_a_cover() {
        let bytes = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../packages/test-corpus/core/synthetic.pdf"
        ))
        .unwrap();
        let inspection = inspect(&bytes).unwrap();
        assert_eq!(inspection.metadata.format, yuga_core::BookFormat::Pdf);
        assert_eq!(
            inspection.metadata.title.as_deref(),
            Some("The Synthetic Atlas")
        );
        assert!(inspection.cover.is_none());
    }

    #[test]
    fn refuses_what_is_not_a_book() {
        assert!(matches!(inspect(b"not a book"), Err(CommandError::Epub(_))));
    }
}
