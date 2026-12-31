//! Desktop: the library folder's `.yuga-sync` folder, where Yuga's devices
//! swap their changes through whatever syncs the library folder (OneDrive,
//! Dropbox, Google Drive, iCloud Drive). See docs/adr/0012-sync.md.
//!
//! The only place the app writes in the library folder. Paths are relative to
//! `.yuga-sync`, with plain names: `<folder>/<file>.json`, or a cover thumbnail
//! `<folder>/covers/<file>.jpg` (see `check_sync_path`). Nothing can reach the
//! books. Each device writes only files of its own, whole: to a
//! hidden name first, then renamed, so other devices never see half a file.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::{COVERS_DIR, check_device, check_sync_path, plain_name as plain};
use crate::{Error, Result};
pub use crate::{MAX_SYNC_FILE_BYTES, SYNC_DIR};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncEntry {
    /// Relative to `.yuga-sync`, `/`-separated.
    pub path: String,
    pub size: u64,
}

/// `.yuga-sync/<path>`, if `path` is a sync file's.
pub fn resolve(root: &Path, path: &str) -> Result<PathBuf> {
    check_sync_path(path)?;
    let mut full = root.join(SYNC_DIR);
    full.extend(path.split('/'));
    Ok(full)
}

/// Refuses a `.yuga-sync`, or a folder in it, that is a symlink: it could point anywhere.
fn check_no_links(root: &Path, path: &Path) -> Result<()> {
    let base = root.join(SYNC_DIR);
    let mut at = base.clone();
    let check = |p: &Path| -> Result<()> {
        match fs::symlink_metadata(p) {
            Ok(m) if m.file_type().is_symlink() => {
                Err(Error::OutsideFolder(p.display().to_string()))
            }
            _ => Ok(()),
        }
    };
    check(&at)?;
    if let Ok(rest) = path.strip_prefix(&base) {
        for c in rest.components() {
            at.push(c);
            check(&at)?;
        }
    }
    Ok(())
}

/// Every sync file, two levels deep at most; none if there is no `.yuga-sync` yet.
/// Cover thumbnails are not listed: they are read by name.
pub fn list(root: &Path) -> Result<Vec<SyncEntry>> {
    let base = root.join(SYNC_DIR);
    check_no_links(root, &base)?;
    let mut found = Vec::new();
    let Ok(entries) = fs::read_dir(&base) else {
        return Ok(found);
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        if !plain(&name) || kind.is_symlink() {
            continue;
        }
        if kind.is_file() && name.ends_with(".json") {
            found.push(SyncEntry {
                size: entry.metadata().map_or(0, |m| m.len()),
                path: name,
            });
        } else if kind.is_dir() {
            let Ok(inner) = fs::read_dir(entry.path()) else {
                continue;
            };
            for file in inner.flatten() {
                let file_name = file.file_name().to_string_lossy().into_owned();
                let is_file = file.file_type().is_ok_and(|k| k.is_file());
                if is_file && plain(&file_name) && file_name.ends_with(".json") {
                    found.push(SyncEntry {
                        size: file.metadata().map_or(0, |m| m.len()),
                        path: format!("{name}/{file_name}"),
                    });
                }
            }
        }
    }
    found.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(found)
}

pub fn read(root: &Path, path: &str) -> Result<Vec<u8>> {
    let full = resolve(root, path)?;
    check_no_links(root, &full)?;
    let meta = fs::symlink_metadata(&full)?;
    if !meta.is_file() {
        return Err(Error::OutsideFolder(path.to_string()));
    }
    if meta.len() > MAX_SYNC_FILE_BYTES {
        return Err(Error::TooLarge);
    }
    Ok(fs::read(full)?)
}

/// Writes the file whole, making its folders. Replaces a file of the same name.
pub fn write(root: &Path, path: &str, data: &[u8]) -> Result<()> {
    if data.len() as u64 > MAX_SYNC_FILE_BYTES {
        return Err(Error::TooLarge);
    }
    let full = resolve(root, path)?;
    if !root.is_dir() {
        return Err(Error::Platform(format!(
            "The library folder {} is not there",
            root.display()
        )));
    }
    check_no_links(root, &full)?;
    let dir = full.parent().expect("a sync file is in .yuga-sync");
    fs::create_dir_all(dir)?;
    check_no_links(root, &full)?;
    let name = full.file_name().expect("a sync file has a name");
    // Hidden while it is written: listings skip it, and cloud apps sync it once renamed.
    let partial = dir.join(format!(".{}.partial", name.to_string_lossy()));
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&partial)?;
    file.write_all(data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(&partial, &full)?;
    Ok(())
}

/// The names of a device's cover thumbnails; none if it has no covers folder.
pub fn list_covers(root: &Path, device: &str) -> Result<Vec<String>> {
    check_device(device)?;
    let dir = root.join(SYNC_DIR).join(device).join(COVERS_DIR);
    check_no_links(root, &dir)?;
    let Ok(entries) = fs::read_dir(&dir) else {
        return Ok(Vec::new());
    };
    let mut names: Vec<String> = entries
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|k| k.is_file()))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|name| check_sync_path(&format!("{device}/{COVERS_DIR}/{name}")).is_ok())
        .collect();
    names.sort();
    Ok(names)
}

/// Removes a device's whole folder; one already gone is fine. Never follows a link.
pub fn remove_device(root: &Path, device: &str) -> Result<()> {
    check_device(device)?;
    let dir = root.join(SYNC_DIR).join(device);
    check_no_links(root, &dir)?;
    // remove_dir_all removes links inside it, never what they point to.
    match fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

/// Removes a sync file; one already gone is fine.
pub fn remove(root: &Path, path: &str) -> Result<()> {
    let full = resolve(root, path)?;
    check_no_links(root, &full)?;
    match fs::remove_file(full) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_lists_and_reads_files_in_the_sync_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(list(root).unwrap(), vec![]);
        write(root, "dev1/00000001.json", b"[1]").unwrap();
        write(root, "dev1/00000002.json", b"[2]").unwrap();
        write(root, "dev2/00000001.json", b"[3]").unwrap();
        write(root, "dev1/00000002.json", b"[22]").unwrap();
        assert_eq!(
            list(root)
                .unwrap()
                .iter()
                .map(|e| (e.path.as_str(), e.size))
                .collect::<Vec<_>>(),
            [
                ("dev1/00000001.json", 3),
                ("dev1/00000002.json", 4),
                ("dev2/00000001.json", 3),
            ]
        );
        assert_eq!(read(root, "dev1/00000002.json").unwrap(), b"[22]");
        assert!(root.join(".yuga-sync/dev1/00000002.json").is_file());
        remove(root, "dev1/00000001.json").unwrap();
        remove(root, "dev1/00000001.json").unwrap();
        assert_eq!(list(root).unwrap().len(), 2);
    }

    #[test]
    fn refuses_anything_outside_it() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(root.join("Emma.epub"), b"book").unwrap();
        for bad in [
            "../Emma.epub",
            "dev1/../../Emma.epub",
            "/etc/passwd.json",
            "a/b/c.json",
            "dev1/.hidden.json",
            ".partial.json",
            "dev1/notes.txt",
            "dev 1/x.json",
            "",
            "dev1\\x.json",
        ] {
            assert!(write(root, bad, b"x").is_err(), "wrote {bad}");
            assert!(read(root, bad).is_err(), "read {bad}");
            assert!(remove(root, bad).is_err(), "removed {bad}");
        }
        assert_eq!(fs::read(root.join("Emma.epub")).unwrap(), b"book");
    }

    #[test]
    fn keeps_a_devices_library_and_covers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        write(root, "dev1/library.json", b"{}").unwrap();
        let cover = [0xff, 0xd8, 0xff, 0x00, 0x80];
        write(root, "dev1/covers/abc-1.jpg", &cover).unwrap();
        write(root, "dev1/covers/abc-2.webp", b"w").unwrap();
        assert_eq!(read(root, "dev1/covers/abc-1.jpg").unwrap(), cover);
        assert!(root.join(".yuga-sync/dev1/covers/abc-1.jpg").is_file());
        // Covers are read by name: listings stay small.
        assert_eq!(
            list(root)
                .unwrap()
                .iter()
                .map(|e| e.path.as_str())
                .collect::<Vec<_>>(),
            ["dev1/library.json"]
        );
        remove(root, "dev1/covers/abc-1.jpg").unwrap();
        assert!(read(root, "dev1/covers/abc-1.jpg").is_err());
        for bad in [
            "dev1/covers/abc.json",
            "dev1/covers/abc.exe",
            "dev1/thumbs/abc.jpg",
            "covers/abc.jpg",
            "dev1/covers/.abc.jpg",
            "dev1/covers/x/abc.jpg",
            "dev1/covers/../library.jpg",
            "a/b/c/d.jpg",
        ] {
            assert!(write(root, bad, b"x").is_err(), "wrote {bad}");
        }
    }

    #[test]
    fn lists_covers_and_forgets_a_device() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        assert_eq!(list_covers(root, "dev1").unwrap(), Vec::<String>::new());
        write(root, "dev1/covers/b.jpg", b"b").unwrap();
        write(root, "dev1/covers/a.png", b"a").unwrap();
        write(root, "dev1/00000001-00000001.json", b"[]").unwrap();
        write(root, "dev2/library.json", b"{}").unwrap();
        fs::write(root.join(".yuga-sync/dev1/covers/.a.png.partial"), b"").unwrap();
        assert_eq!(list_covers(root, "dev1").unwrap(), ["a.png", "b.jpg"]);

        remove_device(root, "dev1").unwrap();
        remove_device(root, "dev1").unwrap();
        assert!(!root.join(".yuga-sync/dev1").exists());
        assert_eq!(list(root).unwrap().len(), 1);
        for bad in ["", "..", ".", "a/b", "../x", ".hidden"] {
            assert!(remove_device(root, bad).is_err(), "removed {bad}");
            assert!(list_covers(root, bad).is_err(), "listed {bad}");
        }
        assert!(root.join(".yuga-sync").is_dir());
    }

    #[test]
    fn skips_files_still_being_written_and_other_files() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let base = root.join(SYNC_DIR).join("dev1");
        fs::create_dir_all(&base).unwrap();
        fs::write(base.join(".00000001.json.partial"), b"[").unwrap();
        fs::write(base.join("00000001.json (conflicted copy)"), b"[]").unwrap();
        fs::write(base.join("desktop.ini"), b"").unwrap();
        assert_eq!(list(root).unwrap(), vec![]);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_symlinks() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::os::unix::fs::symlink(outside.path(), root.join(SYNC_DIR)).unwrap();
        assert!(write(root, "dev1/00000001.json", b"[]").is_err());
        assert!(list(root).is_err());
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join(SYNC_DIR)).unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join(SYNC_DIR).join("dev1")).unwrap();
        assert!(write(root, "dev1/00000001.json", b"[]").is_err());
        assert_eq!(list(root).unwrap(), vec![]);
        assert_eq!(fs::read_dir(outside.path()).unwrap().count(), 0);
    }
}
