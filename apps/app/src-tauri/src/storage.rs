//! Cover thumbnails an older Yuga kept under the app data dir, read only to
//! move them into the library folder (ADR-0013; `db.rs` deletes them after).
//! Covers now live in the folder's `.yuga-sync`, through the library-folder
//! plugin. Paths come from the webview, so they are validated against a
//! strict shape (`covers/<file>`) before touching the filesystem.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::State;
use tauri::ipc::Response;

use crate::error::{CommandError, CommandResult};

const AREAS: &[&str] = &["covers"];

pub struct Storage {
    root: PathBuf,
}

impl Storage {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn resolve(&self, path: &str) -> CommandResult<PathBuf> {
        storage_path(&self.root, path)
    }

    pub fn read(&self, path: &str) -> CommandResult<Vec<u8>> {
        Ok(fs::read(self.resolve(path)?)?)
    }
}

/// `root/covers/<file>` for a storage path (`covers/<file>`), refusing any other shape.
pub fn storage_path(root: &Path, path: &str) -> CommandResult<PathBuf> {
    let invalid = || CommandError::Invalid(format!("invalid storage path `{path}`"));
    let (area, file) = path.split_once('/').ok_or_else(invalid)?;
    let file_ok = !file.is_empty()
        && !file.starts_with('.')
        && file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'));
    if !AREAS.contains(&area) || !file_ok {
        return Err(invalid());
    }
    Ok(root.join(area).join(file))
}

#[tauri::command]
pub fn storage_read(storage: State<'_, Storage>, path: String) -> CommandResult<Response> {
    storage.read(&path).map(Response::new)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_old_covers() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("covers")).unwrap();
        fs::write(dir.path().join("covers/abc-1.jpg"), b"bytes").unwrap();
        let s = Storage::new(dir.path().to_path_buf());
        assert_eq!(s.read("covers/abc-1.jpg").unwrap(), b"bytes");
        assert!(s.read("covers/gone.jpg").is_err());
    }

    #[test]
    fn rejects_paths_outside_the_allowed_shape() {
        let s = Storage::new(PathBuf::from("/nonexistent"));
        for bad in [
            "../etc/passwd",
            "covers/../../x",
            "covers/a/b.jpg",
            "covers/",
            "covers/.hidden",
            "secrets/a.txt",
            "books/a.epub", // books are read from the library folder, never stored
            "/covers/a.jpg",
            "covers\\a.jpg",
            "a.epub",
        ] {
            assert!(
                matches!(s.resolve(bad), Err(CommandError::Invalid(_))),
                "{bad}"
            );
        }
    }
}
