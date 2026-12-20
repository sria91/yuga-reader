//! `yuga-core`: platform-independent library logic shared by the Tauri shell
//! (native) and the web build (via `yuga-core-wasm`).
//!
//! Phase 0 scope: content hashing and EPUB container detection. Metadata,
//! cover extraction and search arrive in Phase 1–2 (see docs/DEVELOPMENT_PLAN.md).

pub mod container;
pub mod hash;

pub use container::{ContainerError, verify_epub_container};
pub use hash::content_hash;

/// Version of the core library, surfaced in the app's About screen.
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
