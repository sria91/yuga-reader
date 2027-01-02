//! Desktop: the folder is a path, picked with the system dialog and kept in
//! `<app config>/library-folder.json`.

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::{
    Access, CalibreBook, Error, Folder, Listing, Result, SyncFile, calibre, sync_files, walk, watch,
};

#[derive(Serialize, Deserialize)]
struct Saved {
    path: PathBuf,
}

type OnChange = Arc<dyn Fn() + Send + Sync>;

/// Who to tell about changes, and the watcher of the current folder.
struct Watching {
    on_change: OnChange,
    on_sync: OnChange,
    watcher: Option<notify::RecommendedWatcher>,
}

pub struct LibraryFolder<R: Runtime> {
    app: AppHandle<R>,
    config: PathBuf,
    root: Mutex<Option<PathBuf>>,
    watching: Mutex<Option<Watching>>,
}

impl<R: Runtime> LibraryFolder<R> {
    pub fn load(app: AppHandle<R>, config: PathBuf) -> Self {
        let root = fs::read(&config)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Saved>(&bytes).ok())
            .map(|s| s.path);
        Self {
            app,
            config,
            root: Mutex::new(root),
            watching: Mutex::new(None),
        }
    }

    fn root(&self) -> Result<PathBuf> {
        self.root.lock().unwrap().clone().ok_or(Error::NotChosen)
    }

    pub fn folder(&self) -> Result<Option<Folder>> {
        Ok(self.root.lock().unwrap().as_deref().map(folder_of))
    }

    pub fn pick(&self) -> Result<Option<Folder>> {
        let mut dialog = self
            .app
            .dialog()
            .file()
            .set_title("Choose your library folder");
        if let Some(current) = self.root.lock().unwrap().as_deref() {
            dialog = dialog.set_directory(current);
        }
        let Some(picked) = dialog.blocking_pick_folder() else {
            return Ok(None);
        };
        let path = picked
            .into_path()
            .map_err(|e| Error::Platform(e.to_string()))?;
        save(&self.config, &Saved { path: path.clone() })?;
        let folder = folder_of(&path);
        if let Some(watching) = self.watching.lock().unwrap().as_mut() {
            watching.watcher = start(&path, &watching.on_change, &watching.on_sync);
        }
        *self.root.lock().unwrap() = Some(path);
        Ok(Some(folder))
    }

    /// A chosen folder that has disappeared (an unplugged drive) still counts
    /// as granted: the scan then reports why it could not be read.
    pub fn access(&self) -> Result<Access> {
        Ok(if self.root.lock().unwrap().is_some() {
            Access::Granted
        } else {
            Access::None
        })
    }

    pub fn list(&self, on_found: impl FnMut(u32)) -> Result<Listing> {
        let root = self.root()?;
        walk::list_books(&root, on_found).map_err(|e| {
            Error::Platform(format!(
                "Could not read the library folder {}: {e}",
                root.display()
            ))
        })
    }

    pub fn read(&self, file_ref: &str) -> Result<Vec<u8>> {
        walk::read_book(&self.root()?, file_ref)
    }

    /// As `read`: a file on disk never waits on a drive, so there is nothing to give up.
    pub fn read_for_scan(&self, file_ref: &str) -> Result<Vec<u8>> {
        self.read(file_ref)
    }

    /// Nothing to give up on the desktop: reads don't wait on a drive.
    pub fn cancel_scan_reads(&self) -> Result<()> {
        Ok(())
    }

    pub fn delete_book(&self, file_ref: &str) -> Result<()> {
        walk::delete_book(&self.root()?, file_ref)
    }

    pub fn calibre_libraries(&self) -> Result<Vec<String>> {
        Ok(calibre::find_libraries(&self.root()?))
    }

    pub fn calibre_books(&self) -> Result<Vec<CalibreBook>> {
        calibre::read_books(&self.root()?)
    }

    /// Reports changes to books to `on_change`, and to sync files to
    /// `on_sync`, replacing any earlier listeners (a reloaded webview asks again).
    pub fn watch(
        &self,
        on_change: impl Fn() + Send + Sync + 'static,
        on_sync: impl Fn() + Send + Sync + 'static,
    ) -> Result<bool> {
        let on_change: OnChange = Arc::new(on_change);
        let on_sync: OnChange = Arc::new(on_sync);
        let watcher = self
            .root
            .lock()
            .unwrap()
            .as_deref()
            .and_then(|root| start(root, &on_change, &on_sync));
        *self.watching.lock().unwrap() = Some(Watching {
            on_change,
            on_sync,
            watcher,
        });
        Ok(true)
    }

    pub fn sync_list(&self) -> Result<Vec<SyncFile>> {
        Ok(sync_files::list(&self.root()?)?
            .into_iter()
            .map(|e| SyncFile {
                path: e.path,
                size: e.size,
            })
            .collect())
    }

    pub fn sync_read(&self, path: &str) -> Result<String> {
        String::from_utf8(sync_files::read(&self.root()?, path)?)
            .map_err(|_| Error::Platform(format!("Sync file {path} is not text")))
    }

    pub fn sync_write(&self, path: &str, text: &str) -> Result<()> {
        sync_files::write(&self.root()?, path, text.as_bytes())
    }

    pub fn sync_read_bytes(&self, path: &str) -> Result<Vec<u8>> {
        sync_files::read(&self.root()?, path)
    }

    pub fn sync_write_bytes(&self, path: &str, bytes: &[u8]) -> Result<()> {
        sync_files::write(&self.root()?, path, bytes)
    }

    pub fn sync_list_covers(&self, device: &str) -> Result<Vec<String>> {
        sync_files::list_covers(&self.root()?, device)
    }

    pub fn sync_remove_device(&self, device: &str) -> Result<()> {
        sync_files::remove_device(&self.root()?, device)
    }

    pub fn sync_remove(&self, path: &str) -> Result<()> {
        sync_files::remove(&self.root()?, path)
    }
}

/// A folder that can't be watched (an unplugged drive) is still scanned on
/// start and by hand.
fn start(
    root: &Path,
    on_change: &OnChange,
    on_sync: &OnChange,
) -> Option<notify::RecommendedWatcher> {
    let (on_change, on_sync) = (on_change.clone(), on_sync.clone());
    watch::start(root, move || on_change(), move || on_sync())
        .inspect_err(|e| eprintln!("library-folder: not watching {}: {e}", root.display()))
        .ok()
}

fn folder_of(path: &Path) -> Folder {
    let name = path.file_name().map_or_else(
        || path.display().to_string(),
        |n| n.to_string_lossy().into_owned(),
    );
    Folder { name }
}

/// Written whole or not at all: synced, then renamed into place.
fn save(config: &Path, saved: &Saved) -> std::io::Result<()> {
    let dir = config.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let partial = config.with_extension("json.partial");
    fs::write(&partial, serde_json::to_vec(saved)?)?;
    OpenOptions::new().write(true).open(&partial)?.sync_all()?;
    fs::rename(&partial, config)?;
    #[cfg(unix)]
    fs::File::open(dir)?.sync_all()?;
    Ok(())
}
