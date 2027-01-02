//! The one folder Yuga Reader reads its library from, in place.
//!
//! The plugin owns the folder choice: only `pick` (the OS folder picker)
//! changes it, so the webview can never point reads at other files. Each
//! platform keeps access its own way:
//!
//! - desktop: the path, in `<app config>/library-folder.json`;
//! - iOS: a security-scoped bookmark (`ios/`);
//! - Android: a persisted Storage Access Framework tree URI (`android/`).
//!
//! Listing rules, the same everywhere: recursive; names ending in `.epub` or
//! `.pdf` in any case; hidden files and folders skipped; symlinks never followed; files
//! over [`MAX_BOOK_BYTES`] and folders named `*.epub` reported as skipped.
//!
//! `sync_list`, `sync_read`, `sync_write`, `sync_read_bytes`, `sync_write_bytes`
//! and `sync_remove` are the library folder's `.yuga-sync` folder, where devices
//! swap their changes (docs/adr/0012-sync.md) and keep their library
//! (docs/adr/0013-library-in-the-folder.md): the only place the app writes in
//! the library folder, besides `delete_book`, which deletes a book the user
//! removed and then asked to delete.
//!
//! On desktop, `watch` reports changes in the folder as they happen, and
//! `calibre_books` reads the details of Calibre libraries in it ([`calibre`]).
//! Mirrors `LibrarySource` in apps/app/src/platform/types.ts.

use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, Response};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::{AppHandle, Manager, Runtime, State};

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod calibre;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod desktop;
#[cfg(any(target_os = "android", target_os = "ios"))]
#[cfg_attr(target_os = "ios", allow(unsafe_code))] // ios_plugin_binding! (mobile.rs)
mod mobile;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod sync_files;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod walk;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod watch;

#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub use desktop::LibraryFolder;
#[cfg(any(target_os = "android", target_os = "ios"))]
pub use mobile::LibraryFolder;

/// Larger files are skipped by the scan rather than read into memory.
pub const MAX_BOOK_BYTES: u64 = 512 * 1024 * 1024;

/// The library folder's folder of sync files (ADR-0012). Hidden, so scans and
/// file managers pass it by.
pub const SYNC_DIR: &str = ".yuga-sync";

/// Sync files are small: a device's changes since it last wrote.
pub const MAX_SYNC_FILE_BYTES: u64 = 64 * 1024 * 1024;

/// A plain name: letters, digits, `-`, `_` and `.`, not starting with `.`.
pub(crate) fn plain_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

/// The folder in a device's folder that holds its cover thumbnails.
pub const COVERS_DIR: &str = "covers";

/// What a cover thumbnail's name may end in.
const COVER_EXTENSIONS: &[&str] = &[".jpg", ".png", ".gif", ".webp", ".svg", ".avif"];

/// A sync file's path, relative to `.yuga-sync`, plain names only:
/// `<file>.json`, `<folder>/<file>.json` (change files and a device's
/// `library.json`), or `<folder>/covers/<file>.<jpg|png|gif|webp|svg|avif>` (its
/// cover thumbnails). Nothing else can be reached, on any platform: the
/// native side checks again.
/// A device's folder in `.yuga-sync`: one plain name.
pub(crate) fn check_device(device: &str) -> Result<()> {
    if !plain_name(device) {
        return Err(Error::OutsideFolder(device.to_string()));
    }
    Ok(())
}

pub(crate) fn check_sync_path(path: &str) -> Result<()> {
    let parts: Vec<&str> = path.split('/').collect();
    let plain = parts.iter().all(|p| plain_name(p));
    let ok = match parts.as_slice() {
        [file] | [_, file] => file.ends_with(".json"),
        [_, covers, file] => {
            *covers == COVERS_DIR && COVER_EXTENSIONS.iter().any(|ext| file.ends_with(ext))
        }
        _ => false,
    };
    if !plain || !ok {
        return Err(Error::OutsideFolder(path.to_string()));
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Folder {
    /// Display name only.
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceFile {
    /// What `read` needs: a relative path, or an Android document id.
    #[serde(rename = "ref")]
    pub file_ref: String,
    /// Relative to the folder, `/`-separated.
    pub path: String,
    pub size: u64,
    pub modified_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Skipped {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Listing {
    pub files: Vec<SourceFile>,
    pub skipped: Vec<Skipped>,
    /// Some folder couldn't be listed: books not listed may still be there.
    #[serde(default)]
    pub incomplete: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CalibreSeries {
    pub name: String,
    pub index: Option<f64>,
}

/// One EPUB or PDF in a Calibre library ([`calibre`], desktop only), with Calibre's details for it. Fields Calibre
/// leaves empty are `None` (or empty lists).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CalibreBook {
    /// Calibre's own id for the book: its `uuid`, which survives Calibre
    /// renaming and moving the book's folder; `<uuid>:pdf` for its PDF, a book
    /// of its own beside the EPUB.
    pub key: String,
    /// The EPUB or PDF, relative to the library folder: what a scan records as its path.
    pub file: String,
    /// `cover.jpg` beside it, relative to the library folder, if Calibre has one.
    pub cover: Option<String>,
    pub title: Option<String>,
    pub authors: Vec<String>,
    pub series: Option<CalibreSeries>,
    pub tags: Vec<String>,
    /// Plain text: Calibre keeps comments as HTML.
    pub description: Option<String>,
    pub publisher: Option<String>,
    /// Calibre's first language code (ISO 639-2, e.g. "eng").
    pub language: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Access {
    Granted,
    /// Chosen, but access was lost (e.g. revoked in Android settings).
    Prompt,
    None,
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("No library folder is chosen")]
    NotChosen,
    #[error("Not a file in the library folder: `{0}`")]
    OutsideFolder(String),
    #[error("The file is larger than 512 MiB")]
    TooLarge,
    #[error("{0}")]
    Platform(String),
}

impl Serialize for Error {
    fn serialize<S: serde::Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[tauri::command]
async fn folder<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Option<Folder>> {
    state.folder()
}

#[tauri::command]
async fn pick<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Option<Folder>> {
    state.pick()
}

#[tauri::command]
async fn access<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Access> {
    state.access()
}

/// `progress` gets the number of books found so far (desktop only).
#[tauri::command]
async fn list<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    progress: Channel<u32>,
) -> Result<Listing> {
    state.list(move |found| {
        let _ = progress.send(found);
    })
}

/// What changed in the folder: books (rescan), or sync files (sync).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Changed {
    Books,
    Sync,
}

/// Sends `books` on `changed` whenever a book in the folder may have changed,
/// and `sync` when another device's sync files may have, until the app quits;
/// follows the folder when another is picked. Resolves to false where the
/// platform can't watch (iOS, Android): the app rescans and syncs when it
/// comes back to the foreground instead.
#[tauri::command]
async fn watch<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    changed: Channel<Changed>,
) -> Result<bool> {
    let sync = changed.clone();
    state.watch(
        move || {
            let _ = changed.send(Changed::Books);
        },
        move || {
            let _ = sync.send(Changed::Sync);
        },
    )
}

/// A sync file, relative to `.yuga-sync`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncFile {
    pub path: String,
    pub size: u64,
}

/// The sync files in the library folder; none before the first sync.
#[tauri::command]
async fn sync_list<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Vec<SyncFile>> {
    state.sync_list()
}

#[tauri::command]
async fn sync_read<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    path: String,
) -> Result<String> {
    state.sync_read(&path)
}

/// The names of a device's cover thumbnails (`<device>/covers/`); none if it has none.
#[tauri::command]
async fn sync_list_covers<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    device: String,
) -> Result<Vec<String>> {
    state.sync_list_covers(&device)
}

/// Removes a device's whole folder in `.yuga-sync`: forgetting a device no longer used.
#[tauri::command]
async fn sync_remove_device<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    device: String,
) -> Result<()> {
    state.sync_remove_device(&device)
}

/// Removes one of this device's sync files, replaced by a later one.
#[tauri::command]
async fn sync_remove<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    path: String,
) -> Result<()> {
    state.sync_remove(&path)
}

/// Writes a sync file whole (its folder made as needed).
#[tauri::command]
async fn sync_write<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    path: String,
    text: String,
) -> Result<()> {
    state.sync_write(&path, &text)
}

/// A sync file's bytes, such as a cover thumbnail.
#[tauri::command]
async fn sync_read_bytes<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    path: String,
) -> Result<Response> {
    Ok(Response::new(state.sync_read_bytes(&path)?))
}

/// `invoke('plugin:library-folder|sync_write_bytes', bytes, { headers: { 'x-path': path } })`:
/// writes a sync file whole from raw bytes.
#[tauri::command]
async fn sync_write_bytes<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let path = request
        .headers()
        .get("x-path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| Error::Platform("sync_write_bytes needs an x-path header".into()))?;
    // Raw on desktop; where the IPC falls back to JSON, an array of numbers.
    let bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(serde_json::Value::Array(items)) => items
            .iter()
            .map(|v| v.as_u64().and_then(|n| u8::try_from(n).ok()))
            .collect::<Option<Vec<u8>>>()
            .ok_or_else(|| Error::Platform("sync_write_bytes needs bytes".into()))?,
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(Error::Platform("sync_write_bytes needs bytes".into()));
        }
    };
    state.sync_write_bytes(path, &bytes)
}

#[tauri::command]
async fn read<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    file_ref: String,
) -> Result<Response> {
    Ok(Response::new(state.read(&file_ref)?))
}

/// Deletes a book file from the folder for good (a removed book the user
/// asked to delete): only an EPUB or PDF the scan could list, never anything else.
#[tauri::command]
async fn delete_book<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
    file_ref: String,
) -> Result<()> {
    state.delete_book(&file_ref)
}

/// Where Calibre libraries are in the folder, relative to it ("" for the
/// folder itself). Empty on iOS and Android.
#[tauri::command]
async fn calibre_libraries<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Vec<String>> {
    state.calibre_libraries()
}

/// Calibre's details for every EPUB in those libraries, read without changing them.
#[tauri::command]
async fn calibre_books<R: Runtime>(
    _app: AppHandle<R>,
    state: State<'_, LibraryFolder<R>>,
) -> Result<Vec<CalibreBook>> {
    state.calibre_books()
}

/// On desktop, also register `tauri_plugin_dialog::init()` (before or after
/// this one): `pick` uses its Rust API. It can't be registered from here, as
/// plugin setup runs with the plugin store locked.
pub fn init<R: Runtime>() -> TauriPlugin<R> {
    Builder::<R>::new("library-folder")
        .invoke_handler(tauri::generate_handler![
            folder,
            pick,
            access,
            list,
            read,
            delete_book,
            watch,
            calibre_libraries,
            calibre_books,
            sync_list,
            sync_read,
            sync_write,
            sync_read_bytes,
            sync_write_bytes,
            sync_list_covers,
            sync_remove_device,
            sync_remove
        ])
        .setup(|app, api| {
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let _ = api;
                let config = app.path().app_config_dir()?.join("library-folder.json");
                app.manage(LibraryFolder::load(app.clone(), config));
            }
            #[cfg(any(target_os = "android", target_os = "ios"))]
            app.manage(mobile::init(app, api)?);
            Ok(())
        })
        .build()
}
