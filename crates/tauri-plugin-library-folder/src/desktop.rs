//! Desktop: the folder is a path, picked with the system dialog and kept in
//! `<app config>/library-folder.json`.

use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Runtime};
use tauri_plugin_dialog::DialogExt;

use crate::{Access, Error, Folder, Listing, Result, walk};

#[derive(Serialize, Deserialize)]
struct Saved {
    path: PathBuf,
}

pub struct LibraryFolder<R: Runtime> {
    app: AppHandle<R>,
    config: PathBuf,
    root: Mutex<Option<PathBuf>>,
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
