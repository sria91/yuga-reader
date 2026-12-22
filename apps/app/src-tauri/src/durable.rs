//! Crash-safe file replacement. Writing `x.partial` and renaming it is not
//! enough on its own: without a sync, a crash or power loss can keep the
//! rename but lose the contents (ext4 on Android does this), leaving an empty
//! book that the database, which does sync, still points to.

use std::fs::{self, OpenOptions};
use std::io;
use std::path::Path;

/// Flushes `partial` to disk, renames it to `target`, then flushes the
/// directory entry. After a crash `target` is either absent or complete.
pub fn persist(partial: &Path, target: &Path) -> io::Result<()> {
    // Write access: Windows refuses to flush a read-only handle.
    OpenOptions::new().write(true).open(partial)?.sync_all()?;
    fs::rename(partial, target)?;
    sync_dir(target.parent().unwrap_or(Path::new(".")))
}

#[cfg(unix)]
fn sync_dir(dir: &Path) -> io::Result<()> {
    fs::File::open(dir)?.sync_all()
}

/// Windows has no directory handles to sync; NTFS journals the rename.
#[cfg(not(unix))]
fn sync_dir(_dir: &Path) -> io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_the_target_with_the_partial_file() {
        let dir = std::env::temp_dir().join(format!("yuga-durable-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let (partial, target) = (dir.join("a.partial"), dir.join("a"));
        fs::write(&target, b"old").unwrap();
        fs::write(&partial, b"new").unwrap();
        persist(&partial, &target).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"new");
        assert!(!partial.exists());
        fs::remove_dir_all(&dir).unwrap();
    }
}
