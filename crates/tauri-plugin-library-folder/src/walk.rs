//! Listing and reading a library folder on a plain file system (desktop).

use std::collections::VecDeque;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use crate::{Error, Listing, MAX_BOOK_BYTES, Result, Skipped, SourceFile};

/// Compares bytes, not a string slice: the last bytes of a name can start
/// inside a multi-byte character ("Ó Briain, Émile"), which a slice would panic on.
fn has_extension(name: &str, extension: &[u8]) -> bool {
    let name = name.as_bytes();
    name.len() > extension.len()
        && name[name.len() - extension.len()..].eq_ignore_ascii_case(extension)
}

fn is_epub_name(name: &str) -> bool {
    has_extension(name, b".epub")
}

/// A book the library reads: an EPUB or a PDF.
pub(crate) fn is_book_name(name: &str) -> bool {
    is_epub_name(name) || has_extension(name, b".pdf")
}

/// Every book (EPUB or PDF) under `root`, by the rules in the crate docs. Fails only if
/// `root` itself cannot be read; unreadable subfolders are reported as skipped.
pub fn list_books(root: &Path, mut on_found: impl FnMut(u32)) -> io::Result<Listing> {
    let mut listing = Listing::default();
    // Breadth-first: the reported count climbs steadily on deep trees.
    let mut pending: VecDeque<(PathBuf, String)> =
        VecDeque::from([(root.to_path_buf(), String::new())]);
    let mut first = true;

    while let Some((dir, rel)) = pending.pop_front() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(e) if first => return Err(e),
            Err(e) => {
                listing.incomplete = true;
                listing.skipped.push(Skipped {
                    path: rel,
                    reason: format!("Could not open the folder: {e}"),
                });
                continue;
            }
        };
        first = false;

        for entry in entries {
            let Ok(entry) = entry else { continue };
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let path = if rel.is_empty() {
                name.clone()
            } else {
                format!("{rel}/{name}")
            };
            // `DirEntry::file_type` does not follow symlinks: links are neither files nor folders here.
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                if is_epub_name(&name) {
                    listing.skipped.push(Skipped {
                        path,
                        reason: "An unpacked EPUB folder (as Apple Books keeps them); zip it to read it here".into(),
                    });
                } else {
                    pending.push_back((entry.path(), path));
                }
            } else if kind.is_file() && is_book_name(&name) {
                let Ok(meta) = entry.metadata() else { continue };
                if meta.len() > MAX_BOOK_BYTES {
                    listing.skipped.push(Skipped {
                        path,
                        reason: "Larger than 512 MiB".into(),
                    });
                    continue;
                }
                let modified_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map_or(0, |d| d.as_millis() as u64);
                listing.files.push(SourceFile {
                    file_ref: path.clone(),
                    path,
                    size: meta.len(),
                    modified_ms,
                });
                if listing.files.len() % 50 == 0 {
                    on_found(listing.files.len() as u32);
                }
            }
        }
    }
    on_found(listing.files.len() as u32);
    Ok(listing)
}

/// The file `file_ref` names under `root`, refusing anything that would leave it.
pub fn resolve(root: &Path, file_ref: &str) -> Result<PathBuf> {
    let outside = || Error::OutsideFolder(file_ref.to_string());
    if file_ref.is_empty() || file_ref.contains(['\\', '\0', ':']) {
        return Err(outside());
    }
    let mut path = root.to_path_buf();
    for part in file_ref.split('/') {
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(c)), None) => path.push(c),
            _ => return Err(outside()),
        }
    }
    // Canonical paths: a symlink in the folder that points out of it is refused too.
    let real = path.canonicalize().map_err(|_| outside())?;
    if !real.starts_with(root.canonicalize()?) {
        return Err(outside());
    }
    let meta = fs::metadata(&real)?;
    if !meta.is_file() {
        return Err(outside());
    }
    if meta.len() > MAX_BOOK_BYTES {
        return Err(Error::TooLarge);
    }
    Ok(real)
}

pub fn read_book(root: &Path, file_ref: &str) -> Result<Vec<u8>> {
    Ok(fs::read(resolve(root, file_ref)?)?)
}

/// Deletes a book from the folder for good, as asked for removed books. Only
/// a file the scan could have listed: an `.epub` or `.pdf` file, no hidden part on the
/// way (so never the sync files), not a symlink, inside the folder. A file
/// already gone counts as deleted.
pub fn delete_book(root: &Path, file_ref: &str) -> Result<()> {
    let outside = || Error::OutsideFolder(file_ref.to_string());
    if !is_book_name(file_ref) || file_ref.contains(['\\', '\0', ':']) {
        return Err(outside());
    }
    let mut path = root.to_path_buf();
    for part in file_ref.split('/') {
        let mut components = Path::new(part).components();
        match (components.next(), components.next()) {
            (Some(Component::Normal(c)), None) if !part.starts_with('.') => path.push(c),
            _ => return Err(outside()),
        }
    }
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
        Ok(meta) if !meta.file_type().is_file() => return Err(outside()),
        Ok(_) => {}
    }
    // `resolve` checks the parts and that no folder on the way leads out.
    let real = match resolve(root, file_ref) {
        Err(Error::TooLarge) => path.canonicalize()?,
        other => other?,
    };
    fs::remove_file(real)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, rel: &str, bytes: &[u8]) {
        let p = root.join(rel);
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, bytes).unwrap();
    }

    fn paths(listing: &Listing) -> Vec<String> {
        let mut p: Vec<_> = listing.files.iter().map(|f| f.path.clone()).collect();
        p.sort();
        p
    }

    #[test]
    fn lists_epubs_and_pdfs_recursively_in_any_case() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "a.epub", b"one");
        put(dir.path(), "Papers/Atlas.Pdf", b"two");
        put(dir.path(), "Papers/pdf", b"x");
        put(dir.path(), "Papers/.pdf", b"x");
        put(dir.path(), "Papers/notes.pdf.txt", b"x");
        put(dir.path(), "Fiction/Austen/Emma.EPUB", b"two!");
        put(dir.path(), "Fiction/notes.txt", b"x");
        put(dir.path(), "Fiction/epub", b"x");
        put(dir.path(), "Fiction/.epub", b"x");
        let listing = list_books(dir.path(), |_| {}).unwrap();
        assert_eq!(
            paths(&listing),
            ["Fiction/Austen/Emma.EPUB", "Papers/Atlas.Pdf", "a.epub"]
        );
        let emma = listing
            .files
            .iter()
            .find(|f| f.path.ends_with("EPUB"))
            .unwrap();
        assert_eq!(emma.file_ref, "Fiction/Austen/Emma.EPUB");
        assert_eq!(emma.size, 4);
        assert!(emma.modified_ms > 1_600_000_000_000);
        assert!(listing.skipped.is_empty());
    }

    #[test]
    fn lists_names_in_any_script() {
        let dir = tempfile::tempdir().unwrap();
        // The last five bytes of each of these begin inside a multi-byte character.
        put(dir.path(), "Ó Briain, Émile/Émile.epub", b"x");
        put(dir.path(), "Ó Briain, Émile/notes É", b"x");
        put(dir.path(), "日本語/こころ.EPUB", b"x");
        put(dir.path(), "日本語/こころ", b"x");
        assert_eq!(
            paths(&list_books(dir.path(), |_| {}).unwrap()),
            ["Ó Briain, Émile/Émile.epub", "日本語/こころ.EPUB"]
        );
    }

    #[test]
    fn skips_hidden_files_and_folders() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), ".hidden.epub", b"x");
        put(dir.path(), ".Trash/old.epub", b"x");
        put(dir.path(), "visible.epub", b"x");
        assert_eq!(
            paths(&list_books(dir.path(), |_| {}).unwrap()),
            ["visible.epub"]
        );
    }

    #[test]
    fn reports_unpacked_epub_folders() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "Bundle.epub/mimetype", b"application/epub+zip");
        let listing = list_books(dir.path(), |_| {}).unwrap();
        assert!(listing.files.is_empty());
        assert_eq!(listing.skipped[0].path, "Bundle.epub");
    }

    #[test]
    fn reports_files_too_large_to_read() {
        let dir = tempfile::tempdir().unwrap();
        let f = fs::File::create(dir.path().join("huge.epub")).unwrap();
        f.set_len(MAX_BOOK_BYTES + 1).unwrap(); // sparse: no real disk use
        let listing = list_books(dir.path(), |_| {}).unwrap();
        assert!(listing.files.is_empty());
        assert_eq!(listing.skipped[0].path, "huge.epub");
        assert!(matches!(
            resolve(dir.path(), "huge.epub"),
            Err(Error::TooLarge)
        ));
    }

    #[test]
    fn reports_progress_and_a_final_count() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..120 {
            put(dir.path(), &format!("b/{i}.epub"), b"x");
        }
        let mut seen = vec![];
        list_books(dir.path(), |n| seen.push(n)).unwrap();
        assert_eq!(seen, [50, 100, 120]);
    }

    #[test]
    fn fails_when_the_folder_itself_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        assert!(list_books(&dir.path().join("nope"), |_| {}).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn says_when_a_subfolder_could_not_be_listed() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "a.epub", b"x");
        put(dir.path(), "Locked/b.epub", b"x");
        let locked = dir.path().join("Locked");
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
        let listing = list_books(dir.path(), |_| {});
        fs::set_permissions(&locked, fs::Permissions::from_mode(0o755)).unwrap();
        let listing = listing.unwrap();
        assert_eq!(paths(&listing), ["a.epub"]);
        assert!(listing.incomplete);
        assert_eq!(listing.skipped[0].path, "Locked");

        assert!(!list_books(dir.path(), |_| {}).unwrap().incomplete);
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_symlinks() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        put(outside.path(), "secret.epub", b"x");
        put(dir.path(), "real/book.epub", b"x");
        symlink(dir.path(), dir.path().join("real/loop")).unwrap();
        symlink(outside.path(), dir.path().join("elsewhere")).unwrap();
        symlink(
            outside.path().join("secret.epub"),
            dir.path().join("linked.epub"),
        )
        .unwrap();

        assert_eq!(
            paths(&list_books(dir.path(), |_| {}).unwrap()),
            ["real/book.epub"]
        );
        assert!(matches!(
            resolve(dir.path(), "elsewhere/secret.epub"),
            Err(Error::OutsideFolder(_))
        ));
        assert!(matches!(
            resolve(dir.path(), "linked.epub"),
            Err(Error::OutsideFolder(_))
        ));
    }

    #[test]
    fn reads_only_files_inside_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        put(dir.path(), "Shelf/book.epub", b"bytes");
        put(dir.path(), "Shelf/sub/x.epub", b"x");
        assert_eq!(read_book(dir.path(), "Shelf/book.epub").unwrap(), b"bytes");
        for bad in [
            "",
            "../book.epub",
            "Shelf/../Shelf/book.epub",
            "./Shelf/book.epub",
            "/etc/passwd",
            "Shelf//book.epub",
            "Shelf\\book.epub",
            "C:/book.epub",
            "Shelf/sub",
            "Shelf/missing.epub",
        ] {
            assert!(
                matches!(resolve(dir.path(), bad), Err(Error::OutsideFolder(_))),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn deletes_only_books_in_the_folder() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        put(root, "Austen/Emma.epub", b"book");
        put(root, "notes.txt", b"x");
        put(root, ".yuga-sync/a/library.json", b"{}");
        put(root, ".hidden/b.epub", b"x");
        fs::create_dir_all(root.join("Folder.epub")).unwrap();

        put(root, "Papers/Atlas.PDF", b"book");
        delete_book(root, "Austen/Emma.epub").unwrap();
        assert!(!root.join("Austen/Emma.epub").exists());
        assert!(root.join("Austen").is_dir(), "only the file goes");
        delete_book(root, "Papers/Atlas.PDF").unwrap();
        assert!(!root.join("Papers/Atlas.PDF").exists());
        // Already gone: nothing to do.
        delete_book(root, "Austen/Emma.epub").unwrap();

        for refused in [
            "notes.txt",
            "notes.pdf.txt",
            ".yuga-sync/a/library.json",
            ".hidden/b.epub",
            "Folder.epub",
            "../outside.epub",
            "/etc/x.epub",
            "a\\b.epub",
        ] {
            assert!(delete_book(root, refused).is_err(), "{refused}");
        }
        assert!(root.join("notes.txt").exists());
        assert!(root.join(".hidden/b.epub").exists());
        assert!(root.join("Folder.epub").is_dir());
    }

    #[cfg(unix)]
    #[test]
    fn never_deletes_through_a_symlink() {
        let outside = tempfile::tempdir().unwrap();
        put(outside.path(), "kept.epub", b"x");
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::os::unix::fs::symlink(outside.path().join("kept.epub"), root.join("link.epub"))
            .unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("away")).unwrap();
        assert!(delete_book(root, "link.epub").is_err());
        assert!(delete_book(root, "away/kept.epub").is_err());
        assert!(outside.path().join("kept.epub").exists());
        assert!(root.join("link.epub").symlink_metadata().is_ok());
    }
}
