//! Copies of cover thumbnails in the system's cache folder, so a cover shown
//! once is read from the device after, not from the library folder, which on
//! a cloud drive is a download each time. Never the only copy: the covers
//! live in the folder's `.yuga-sync` (ADR-0013), and the system may empty
//! this folder whenever it likes. Paths are storage paths (`covers/<file>`),
//! checked as `storage.rs` checks them.

use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;

use tauri::State;
use tauri::ipc::{Request, Response};

use crate::error::{CommandError, CommandResult};
use crate::ipc::body_bytes;
use crate::storage::storage_path;

pub struct CoverCache {
    root: PathBuf,
}

impl CoverCache {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// The cached copy; `None` if there is none.
    pub fn read(&self, path: &str) -> CommandResult<Option<Vec<u8>>> {
        match fs::read(storage_path(&self.root, path)?) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    /// Written whole: under a temporary name, then renamed, so a read never sees part of it.
    pub fn write(&self, path: &str, bytes: &[u8]) -> CommandResult<()> {
        let target = storage_path(&self.root, path)?;
        let dir = target.parent().expect("a storage path has a folder");
        fs::create_dir_all(dir)?;
        let name = target.file_name().expect("a storage path has a file name");
        let partial = dir.join(format!(".{}.partial", name.to_string_lossy()));
        fs::write(&partial, bytes)?;
        fs::rename(&partial, &target)?;
        Ok(())
    }

    /// One already gone is fine.
    pub fn remove(&self, path: &str) -> CommandResult<()> {
        match fs::remove_file(storage_path(&self.root, path)?) {
            Err(e) if e.kind() != ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }
}

/// The cached cover's bytes; empty if there is none (a cover is never empty).
#[tauri::command]
pub fn cover_cache_read(cache: State<'_, CoverCache>, path: String) -> CommandResult<Response> {
    Ok(Response::new(cache.read(&path)?.unwrap_or_default()))
}

/// Called as `invoke('cover_cache_write', bytes, { headers: { path } })`.
#[tauri::command]
pub fn cover_cache_write(cache: State<'_, CoverCache>, request: Request<'_>) -> CommandResult<()> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| CommandError::Invalid("no path".into()))?;
    cache.write(path, &body_bytes(&request)?)
}

#[tauri::command]
pub fn cover_cache_remove(cache: State<'_, CoverCache>, path: String) -> CommandResult<()> {
    cache.remove(&path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_reads_and_forgets_covers() {
        let dir = tempfile::tempdir().unwrap();
        let cache = CoverCache::new(dir.path().to_path_buf());
        assert_eq!(cache.read("covers/a.jpg").unwrap(), None);
        cache.write("covers/a.jpg", b"one").unwrap();
        cache.write("covers/a.jpg", b"two").unwrap();
        assert_eq!(
            cache.read("covers/a.jpg").unwrap().as_deref(),
            Some(&b"two"[..])
        );
        assert!(!dir.path().join("covers/.a.jpg.partial").exists());
        cache.remove("covers/a.jpg").unwrap();
        cache.remove("covers/a.jpg").unwrap();
        assert_eq!(cache.read("covers/a.jpg").unwrap(), None);
    }

    #[test]
    fn refuses_paths_outside_covers() {
        let cache = CoverCache::new(PathBuf::from("/nonexistent"));
        for bad in [
            "../x.jpg",
            "covers/../../x",
            "covers/a/b.jpg",
            "covers/.hidden",
            "books/a.epub",
        ] {
            assert!(
                matches!(cache.read(bad), Err(CommandError::Invalid(_))),
                "{bad}"
            );
            assert!(
                matches!(cache.write(bad, b"x"), Err(CommandError::Invalid(_))),
                "{bad}"
            );
            assert!(
                matches!(cache.remove(bad), Err(CommandError::Invalid(_))),
                "{bad}"
            );
        }
    }
}
