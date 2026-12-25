//! iOS and Android: the native plugins (`ios/`, `android/`) keep access to the
//! folder and do the listing. Results come back as JSON, so `read` has the
//! native side copy the book into the app's cache and hand over the path;
//! Rust reads that file and deletes it.

use std::path::PathBuf;

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tauri::plugin::{PluginApi, PluginHandle};
use tauri::{AppHandle, Runtime};

use crate::{Access, CalibreBook, Error, Folder, Listing, MAX_BOOK_BYTES, Result};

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
}

#[derive(Deserialize)]
struct CopiedTo {
    path: PathBuf,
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

    // Sync files on iOS and Android come with their own commit.
    pub fn sync_list(&self) -> Result<Vec<crate::SyncFile>> {
        Err(Error::Platform(
            "Sync isn't available on this device yet.".into(),
        ))
    }

    pub fn sync_read(&self, _path: &str) -> Result<String> {
        Err(Error::Platform(
            "Sync isn't available on this device yet.".into(),
        ))
    }

    pub fn sync_write(&self, _path: &str, _text: &str) -> Result<()> {
        Err(Error::Platform(
            "Sync isn't available on this device yet.".into(),
        ))
    }

    pub fn sync_remove(&self, _path: &str) -> Result<()> {
        Err(Error::Platform(
            "Sync isn't available on this device yet.".into(),
        ))
    }

    /// Calibre libraries are a desktop affair: Calibre itself runs only there.
    pub fn calibre_libraries(&self) -> Result<Vec<String>> {
        Ok(Vec::new())
    }

    pub fn calibre_books(&self) -> Result<Vec<CalibreBook>> {
        Ok(Vec::new())
    }

    pub fn read(&self, file_ref: &str) -> Result<Vec<u8>> {
        let copied: CopiedTo = self.call("read", ReadArgs { file_ref })?;
        let bytes = std::fs::read(&copied.path);
        let _ = std::fs::remove_file(&copied.path);
        let bytes = bytes?;
        if bytes.len() as u64 > MAX_BOOK_BYTES {
            return Err(Error::TooLarge);
        }
        Ok(bytes)
    }
}
