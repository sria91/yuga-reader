//! iOS and Android: the native plugins (`ios/`, `android/`) keep access to the
//! folder and do the listing. Results come back as JSON, so `read` has the
//! native side copy the book into the app's cache and hand over the path;
//! Rust reads that file and deletes it.

use std::path::PathBuf;

use base64::Engine;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

use crate::{
    Access, CalibreBook, Error, Folder, Listing, MAX_BOOK_BYTES, MAX_SYNC_FILE_BYTES, Result,
    check_device, check_sync_path,
};

// The Swift entry point, declared as an `extern` fn: the reason this module
// allows unsafe code on iOS (see `mod mobile` in lib.rs).
#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_library_folder);

pub struct LibraryFolder<R: Runtime>(PluginHandle<R>);

pub fn init<R: Runtime, C: DeserializeOwned>(
    _app: &AppHandle<R>,
    api: PluginApi<R, C>,
) -> std::result::Result<LibraryFolder<R>, Box<dyn std::error::Error>> {
    #[cfg(target_os = "android")]
    let handle = api.register_android_plugin("dev.yuga.libraryfolder", "LibraryFolderPlugin")?;
    #[cfg(target_os = "ios")]
    let handle = api.register_ios_plugin(init_plugin_library_folder)?;
    Ok(LibraryFolder(handle))
}

#[derive(Deserialize)]
struct Picked {
    folder: Option<Folder>,
}

#[derive(Deserialize)]
struct AccessResult {
    access: Access,
}

#[derive(Serialize)]
struct ReadArgs<'a> {
    #[serde(rename = "ref")]
    file_ref: &'a str,
    /// A scan's read, which `cancel_scan_reads` gives up.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    scan: bool,
}

#[derive(Deserialize)]
struct CopiedTo {
    path: PathBuf,
}

#[derive(Deserialize)]
struct SyncListing {
    files: Vec<crate::SyncFile>,
}

#[derive(Serialize)]
struct SyncPath<'a> {
    path: &'a str,
}

#[derive(Serialize)]
struct SyncWrite<'a> {
    path: &'a str,
    text: &'a str,
}

#[derive(Deserialize)]
struct SyncText {
    text: String,
}

/// Binary crosses as base64: plugin calls carry JSON.
#[derive(Serialize)]
struct SyncWriteData<'a> {
    path: &'a str,
    data: String,
}

#[derive(Serialize)]
struct SyncDevice<'a> {
    device: &'a str,
}

#[derive(Deserialize)]
struct CoverNames {
    names: Vec<String>,
}

#[derive(Deserialize)]
struct SyncData {
    data: String,
}

impl<R: Runtime> LibraryFolder<R> {
    fn call<T: DeserializeOwned>(&self, command: &str, args: impl Serialize) -> Result<T> {
        self.0
            .run_mobile_plugin(command, args)
            .map_err(|e| Error::Platform(e.to_string()))
    }

    pub fn folder(&self) -> Result<Option<Folder>> {
        Ok(self.call::<Picked>("folder", ())?.folder)
    }

    pub fn pick(&self) -> Result<Option<Folder>> {
        Ok(self.call::<Picked>("pick", ())?.folder)
    }

    pub fn access(&self) -> Result<Access> {
        Ok(self.call::<AccessResult>("access", ())?.access)
    }

    pub fn list(&self, mut on_found: impl FnMut(u32)) -> Result<Listing> {
        let listing: Listing = self.call("list", ())?;
        on_found(listing.files.len() as u32);
        Ok(listing)
    }

    /// Neither platform can watch a folder tree for others' changes reliably.
    pub fn watch(
        &self,
        _on_change: impl Fn() + Send + Sync + 'static,
        _on_sync: impl Fn() + Send + Sync + 'static,
    ) -> Result<bool> {
        Ok(false)
    }

    /// The native side keeps to `.yuga-sync` too; the path is checked here first.
    pub fn sync_list(&self) -> Result<Vec<crate::SyncFile>> {
        Ok(self.call::<SyncListing>("syncList", ())?.files)
    }

    pub fn sync_read(&self, path: &str) -> Result<String> {
        check_sync_path(path)?;
        let read: SyncText = self.call("syncRead", SyncPath { path })?;
        if read.text.len() as u64 > MAX_SYNC_FILE_BYTES {
            return Err(Error::TooLarge);
        }
        Ok(read.text)
    }

    pub fn sync_write(&self, path: &str, text: &str) -> Result<()> {
        check_sync_path(path)?;
        if text.len() as u64 > MAX_SYNC_FILE_BYTES {
            return Err(Error::TooLarge);
        }
        self.call::<serde::de::IgnoredAny>("syncWrite", SyncWrite { path, text })?;
        Ok(())
    }

    pub fn sync_read_bytes(&self, path: &str) -> Result<Vec<u8>> {
        check_sync_path(path)?;
        let read: SyncData = self.call("syncReadBytes", SyncPath { path })?;
        let bytes = BASE64
            .decode(read.data)
            .map_err(|e| Error::Platform(format!("Sync file {path} came back garbled: {e}")))?;
        if bytes.len() as u64 > MAX_SYNC_FILE_BYTES {
            return Err(Error::TooLarge);
        }
        Ok(bytes)
    }

    pub fn sync_write_bytes(&self, path: &str, bytes: &[u8]) -> Result<()> {
        check_sync_path(path)?;
        if bytes.len() as u64 > MAX_SYNC_FILE_BYTES {
            return Err(Error::TooLarge);
        }
        let data = BASE64.encode(bytes);
        self.call::<serde::de::IgnoredAny>("syncWriteBytes", SyncWriteData { path, data })?;
        Ok(())
    }

    pub fn sync_list_covers(&self, device: &str) -> Result<Vec<String>> {
        check_device(device)?;
        let listed: CoverNames = self.call("syncListCovers", SyncDevice { device })?;
        Ok(listed.names)
    }

    pub fn sync_remove_device(&self, device: &str) -> Result<()> {
        check_device(device)?;
        self.call::<serde::de::IgnoredAny>("syncRemoveDevice", SyncDevice { device })?;
        Ok(())
    }

    pub fn sync_remove(&self, path: &str) -> Result<()> {
        check_sync_path(path)?;
        self.call::<serde::de::IgnoredAny>("syncRemove", SyncPath { path })?;
        Ok(())
    }

    /// Calibre libraries are a desktop affair: Calibre itself runs only there.
    pub fn calibre_libraries(&self) -> Result<Vec<String>> {
        Ok(Vec::new())
    }

    pub fn calibre_books(&self) -> Result<Vec<CalibreBook>> {
        Ok(Vec::new())
    }

    pub fn delete_book(&self, file_ref: &str) -> Result<()> {
        self.call::<serde::de::IgnoredAny>(
            "deleteBook",
            ReadArgs {
                file_ref,
                scan: false,
            },
        )?;
        Ok(())
    }

    pub fn read(&self, file_ref: &str) -> Result<Vec<u8>> {
        self.read_as(file_ref, false)
    }

    /// As `read`, for a scan: `cancel_scan_reads` gives it up, waiting or downloading.
    pub fn read_for_scan(&self, file_ref: &str) -> Result<Vec<u8>> {
        self.read_as(file_ref, true)
    }

    /// Gives up the scan's reads not yet done: the scan was stopped.
    pub fn cancel_scan_reads(&self) -> Result<()> {
        self.call::<serde::de::IgnoredAny>("cancelScanReads", ())?;
        Ok(())
    }

    fn read_as(&self, file_ref: &str, scan: bool) -> Result<Vec<u8>> {
        let copied: CopiedTo = self.call("read", ReadArgs { file_ref, scan })?;
        let bytes = std::fs::read(&copied.path);
        let _ = std::fs::remove_file(&copied.path);
        let bytes = bytes?;
        if bytes.len() as u64 > MAX_BOOK_BYTES {
            return Err(Error::TooLarge);
        }
        Ok(bytes)
    }
}
