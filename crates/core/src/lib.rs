//! `yuga-core`: platform-independent library logic shared by the Tauri shell
//! (native) and the web build (via `yuga-core-wasm`).
//!
//! Scope so far: content hashing, EPUB container detection, OPF metadata,
//! cover extraction and cover thumbnails. Search arrives in Phase 2
//! (see docs/DEVELOPMENT_PLAN.md).

pub mod container;
pub mod epub;
pub mod hash;
#[cfg(test)]
mod test_support;
pub mod thumbnail;

pub use container::{ContainerError, verify_epub_container};
pub use epub::{
    BookMetadata, Contributor, Cover, CoverRef, Epub, EpubError, Layout, Series, read_metadata,
};
pub use hash::content_hash;
pub use thumbnail::{
    THUMBNAIL_MAX_HEIGHT, THUMBNAIL_MAX_WIDTH, ThumbnailError, thumbnail, thumbnail_within,
};

/// Version of the core library, surfaced in the app's About screen.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
