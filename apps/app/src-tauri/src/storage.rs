//! The native `BookStorage`: cover thumbnails under the app data dir. Book
//! files are never copied here; they stay in the library folder.
//! Paths come from the webview, so they are validated against a strict shape
//! (`<area>/<file>`) before touching the filesystem.

use std::fs;
use std::path::{Path, PathBuf};

use tauri::State;
use tauri::ipc::{Request, Response};

use crate::error::{CommandError, CommandResult};
use crate::ipc::{body_bytes, header};

const AREAS: &[&str] = &["covers"];

pub struct Storage {
    root: PathBuf,
}

impl Storage {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    fn resolve(&self, path: &str) -> CommandResult<PathBuf> {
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
        Ok(self.root.join(area).join(file))
    }

    pub fn write(&self, path: &str, bytes: &[u8]) -> CommandResult<()> {
        let target = self.resolve(path)?;
        let dir = target.parent().unwrap_or(Path::new("."));
        fs::create_dir_all(dir)?;
        // Write, sync, then rename: a crash never leaves a half-written or
        // empty book (see durable.rs). The caller inserts the database row
        // that refers to it only after this returns.
        let tmp = target.with_extension("partial");
        fs::write(&tmp, bytes)?;
        crate::durable::persist(&tmp, &target)?;
        Ok(())
    }

    pub fn read(&self, path: &str) -> CommandResult<Vec<u8>> {
        Ok(fs::read(self.resolve(path)?)?)
    }

    pub fn remove(&self, path: &str) -> CommandResult<()> {
        match fs::remove_file(self.resolve(path)?) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// `invoke('storage_write', bytes, { headers: { 'x-path': path } })`
#[tauri::command]
pub fn storage_write(storage: State<'_, Storage>, request: Request<'_>) -> CommandResult<()> {
    storage.write(header(&request, "x-path")?, &body_bytes(&request)?)
}

#[tauri::command]
pub fn storage_read(storage: State<'_, Storage>, path: String) -> CommandResult<Response> {
    storage.read(&path).map(Response::new)
}

#[tauri::command]
pub fn storage_remove(storage: State<'_, Storage>, path: String) -> CommandResult<()> {
    storage.remove(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn storage() -> (Storage, PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "yuga-storage-test-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&root);
        (Storage::new(root.clone()), root)
    }

    #[test]
    fn round_trips_and_removes() {
        let (s, root) = storage();
        s.write("covers/abc-1.jpg", b"bytes").unwrap();
        assert_eq!(s.read("covers/abc-1.jpg").unwrap(), b"bytes");
        assert!(!root.join("covers/abc-1.partial").exists());
        s.remove("covers/abc-1.jpg").unwrap();
        assert!(s.read("covers/abc-1.jpg").is_err());
        // Removing again is not an error.
        s.remove("covers/abc-1.jpg").unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn rejects_paths_outside_the_allowed_shape() {
        let (s, _) = storage();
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
