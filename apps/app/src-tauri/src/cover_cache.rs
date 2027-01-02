//! Copies of cover thumbnails in the system's cache folder, so a cover shown
//! once is read from the device after, not from the library folder, which on
//! a cloud drive is a download each time. Never the only copy: the covers
//! live in the folder's `.yuga-sync` (ADR-0013), and the system may empty
//! this folder whenever it likes. Paths are storage paths (`covers/<file>`),
//! checked as `storage.rs` checks them.

use std::fs;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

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

    /// Written whole: under a temporary name of its own, then renamed over the cover (replacing
    /// it, on Windows too), so a read never sees part of it, nor two writes one file.
    pub fn write(&self, path: &str, bytes: &[u8]) -> CommandResult<()> {
        static WRITES: AtomicU64 = AtomicU64::new(0);
        let target = storage_path(&self.root, path)?;
        let dir = target.parent().expect("a storage path has a folder");
        fs::create_dir_all(dir)?;
        let name = target.file_name().expect("a storage path has a file name");
        let n = WRITES.fetch_add(1, Ordering::Relaxed);
        let partial = dir.join(format!(".{}.{n}.partial", name.to_string_lossy()));
        let written = fs::write(&partial, bytes).and_then(|()| fs::rename(&partial, &target));
        if written.is_err() {
            let _ = fs::remove_file(&partial);
        }
        Ok(written?)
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
        let left: Vec<_> = fs::read_dir(dir.path().join("covers")).unwrap().collect();
        assert_eq!(left.len(), 1, "only the cover, no temporary files");
        cache.remove("covers/a.jpg").unwrap();
        cache.remove("covers/a.jpg").unwrap();
        assert_eq!(cache.read("covers/a.jpg").unwrap(), None);
    }

    #[test]
    fn writes_at_once_leave_one_whole_cover() {
        let dir = tempfile::tempdir().unwrap();
        let cache = CoverCache::new(dir.path().to_path_buf());
        let covers: Vec<Vec<u8>> = (0..8u8).map(|i| vec![i; 64 * 1024]).collect();
        std::thread::scope(|s| {
            for bytes in &covers {
                s.spawn(|| cache.write("covers/a.jpg", bytes).unwrap());
            }
        });
        let kept = cache.read("covers/a.jpg").unwrap().unwrap();
        assert!(covers.contains(&kept), "one of the covers, whole");
        assert_eq!(fs::read_dir(dir.path().join("covers")).unwrap().count(), 1);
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
