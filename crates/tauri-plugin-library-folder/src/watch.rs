//! Desktop: watching the library folder for changes, so books added, removed
//! or renamed in Finder, Explorer or a file manager show up without a rescan.
//!
//! The watcher only says that something changed, not what: the app rescans,
//! which reads only new or changed files. Only what a scan could notice
//! counts: EPUB files, and folders made, removed or renamed. Hidden files (such
//! as `.DS_Store`), other files (covers, Calibre's `metadata.opf`), reads, and
//! changes to attributes are ignored. A burst of events (a folder of books
//! being copied in) is reported at most once per [`THROTTLE`]: the app waits
//! for the folder to go quiet before it rescans.
//!
//! Changes to Yuga's own sync files (`.yuga-sync`, written by this and other
//! devices) are reported apart, to `on_sync`: they call for a sync, not a scan.
//!
//! Cloud folders (OneDrive, iCloud Drive) change files' attributes all the
//! time, and macOS reports those changes with every flag the file has had,
//! content changes included. So a book reported as modified counts only if
//! its modification time is after the watch began.

use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use notify::event::{MetadataKind, ModifyKind};
use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::sync_files::SYNC_DIR;

/// The shortest time between two reports.
pub const THROTTLE: Duration = Duration::from_millis(250);

/// Watches `root` and everything under it until the returned watcher is dropped.
pub fn start(
    root: &Path,
    on_change: impl Fn() + Send + 'static,
    on_sync: impl Fn() + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    // Events name canonical paths (on macOS, /private/var rather than /var).
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let roots = [root.to_path_buf(), canonical];
    // A little early: a file's time can lag the clock.
    let since = SystemTime::now() - Duration::from_secs(2);
    let mut last: Option<Instant> = None;
    let mut last_sync: Option<Instant> = None;
    let throttled = |last: &mut Option<Instant>| {
        if last.is_some_and(|at| at.elapsed() < THROTTLE) {
            return true;
        }
        *last = Some(Instant::now());
        false
    };
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // An error (such as dropped events) may hide a change: report it to both.
        let (books, sync) = match &event {
            Ok(e) => (is_relevant(&roots, e, since), touches_sync_files(&roots, e)),
            Err(_) => (true, true),
        };
        if books && !throttled(&mut last) {
            on_change();
        }
        if sync && !throttled(&mut last_sync) {
            on_sync();
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

/// Whether `event` could change what a scan finds, for a watch begun at `since`.
pub fn is_relevant(roots: &[PathBuf], event: &Event, since: SystemTime) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    // No paths: the backend lost track (e.g. a rescan flag). Assume a change.
    event.paths.is_empty()
        || event
            .paths
            .iter()
            .any(|p| !is_hidden(roots, p) && path_matters(p, &event.kind, since))
}

/// Whether `event` is about a sync file (not one still being written, which is hidden).
pub fn touches_sync_files(roots: &[PathBuf], event: &Event) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    event.paths.iter().any(|p| {
        let Some(relative) = roots.iter().find_map(|r| p.strip_prefix(r).ok()) else {
            return false;
        };
        let mut parts = relative.components();
        parts.next() == Some(Component::Normal(SYNC_DIR.as_ref()))
            && parts.all(|c| match c {
                Component::Normal(name) => !name.as_encoded_bytes().starts_with(b"."),
                _ => false,
            })
    })
}

/// Whether this change to `path` could change what a scan finds.
fn path_matters(path: &Path, kind: &EventKind, since: SystemTime) -> bool {
    // An attribute that can't move a book's size or time.
    let attributes_only = matches!(
        kind,
        EventKind::Modify(ModifyKind::Metadata(
            MetadataKind::AccessTime
                | MetadataKind::Extended
                | MetadataKind::Ownership
                | MetadataKind::Permissions
        ))
    );
    let made_moved_or_gone = matches!(
        kind,
        EventKind::Create(_) | EventKind::Remove(_) | EventKind::Modify(ModifyKind::Name(_))
    );
    let metadata = std::fs::symlink_metadata(path).ok();
    if metadata.as_ref().is_some_and(|m| m.is_dir()) {
        // Only a folder made, removed or renamed changes the books in it.
        return !matches!(kind, EventKind::Modify(_)) || made_moved_or_gone;
    }
    if is_epub(path) {
        if attributes_only {
            return false;
        }
        return match metadata {
            // Reported as changed, but not written since the watch began.
            Some(m) if !made_moved_or_gone => m.modified().map_or(true, |t| t >= since),
            _ => true,
        };
    }
    // Gone, and not named like a file: it may have been a folder ("Vol. 2").
    metadata.is_none() && !attributes_only && !has_file_extension(path)
}

fn is_epub(path: &Path) -> bool {
    path.extension()
        .is_some_and(|e| e.eq_ignore_ascii_case("epub"))
}

/// Whether the name ends like a file's, such as `.jpg` or `.opf`.
fn has_file_extension(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| (1..=5).contains(&e.len()) && e.bytes().all(|b| b.is_ascii_alphanumeric()))
}

/// Whether `path` is, or is inside, a hidden file or folder of the library.
fn is_hidden(roots: &[PathBuf], path: &Path) -> bool {
    let Some(relative) = roots.iter().find_map(|r| path.strip_prefix(r).ok()) else {
        return false;
    };
    relative.components().any(|c| match c {
        Component::Normal(name) => name.as_encoded_bytes().starts_with(b"."),
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use notify::event::{AccessKind, CreateKind, ModifyKind, RemoveKind};
    use std::sync::mpsc;

    fn event(kind: EventKind, paths: &[&str]) -> Event {
        Event {
            kind,
            paths: paths.iter().map(PathBuf::from).collect(),
            attrs: Default::default(),
        }
    }

    #[test]
    fn ignores_hidden_files_and_reads() {
        let roots = [PathBuf::from("/Books")];
        let is_relevant = |roots: &[PathBuf], e: &Event| is_relevant(roots, e, SystemTime::now());
        let create = EventKind::Create(CreateKind::File);
        assert!(is_relevant(
            &roots,
            &event(create, &["/Books/Austen/Emma.epub"])
        ));
        assert!(is_relevant(
            &roots,
            &event(EventKind::Remove(RemoveKind::Folder), &["/Books/Austen"])
        ));
        assert!(!is_relevant(&roots, &event(create, &["/Books/.DS_Store"])));
        assert!(!is_relevant(
            &roots,
            &event(create, &["/Books/.Trash/Emma.epub"])
        ));
        assert!(!is_relevant(
            &roots,
            &event(EventKind::Access(AccessKind::Any), &["/Books/Emma.epub"])
        ));
        // A rename out of a hidden folder is still a change.
        let rename = EventKind::Modify(ModifyKind::Any);
        assert!(is_relevant(
            &roots,
            &event(rename, &["/Books/.tmp/Emma.epub", "/Books/Emma.epub"])
        ));
        // The folder's own hidden-looking parent doesn't hide anything.
        assert!(is_relevant(
            &[PathBuf::from("/Users/me/.books")],
            &event(create, &["/Users/me/.books/Emma.epub"])
        ));
        assert!(is_relevant(&roots, &event(EventKind::Other, &[])));
    }

    #[test]
    fn ignores_a_cloud_folder_touching_files_it_doesnt_change() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_path_buf();
        let roots = [root.clone()];
        let book = root.join("Austen/Emma (12)/Emma - Jane Austen.epub");
        std::fs::create_dir_all(book.parent().unwrap()).unwrap();
        std::fs::write(&book, b"book").unwrap();
        std::fs::write(book.with_file_name("cover.jpg"), b"jpg").unwrap();
        let since = SystemTime::now() + Duration::from_secs(60);
        let at = |path: &Path, kind: EventKind| {
            is_relevant(
                &roots,
                &Event {
                    kind,
                    paths: vec![path.to_path_buf()],
                    attrs: Default::default(),
                },
                since,
            )
        };
        let content = EventKind::Modify(ModifyKind::Data(notify::event::DataChange::Content));
        let any = EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any));
        let xattr = EventKind::Modify(ModifyKind::Metadata(MetadataKind::Extended));
        // What OneDrive sends for files it only marks: every flag, content included.
        for kind in [content, any, xattr] {
            assert!(
                !at(&book, kind),
                "{kind:?} on a book written before the watch"
            );
            assert!(!at(&book.with_file_name("cover.jpg"), kind));
            assert!(!at(book.parent().unwrap(), kind), "{kind:?} on a folder");
        }
        // A book written since the watch began did change.
        assert!(is_relevant(
            &roots,
            &Event {
                kind: content,
                paths: vec![book.clone()],
                attrs: Default::default(),
            },
            SystemTime::UNIX_EPOCH,
        ));
        // Folders made, and anything renamed or removed, still count.
        assert!(at(
            &root.join("Austen"),
            EventKind::Create(CreateKind::Folder)
        ));
        assert!(at(
            &book,
            EventKind::Modify(ModifyKind::Name(notify::event::RenameMode::Any))
        ));
        assert!(at(
            &root.join("Brontë"),
            EventKind::Remove(RemoveKind::Folder)
        ));
        assert!(!at(
            &root.join("Brontë/cover.jpg"),
            EventKind::Remove(RemoveKind::File)
        ));
        assert!(at(
            &root.join("Brontë/Jane Eyre.EPUB"),
            EventKind::Remove(RemoveKind::File)
        ));
    }

    #[test]
    fn tells_sync_files_apart() {
        let roots = [PathBuf::from("/Books")];
        let at = |path: &str| {
            let e = event(EventKind::Create(CreateKind::File), &[path]);
            (
                is_relevant(&roots, &e, SystemTime::now()),
                touches_sync_files(&roots, &e),
            )
        };
        assert_eq!(at("/Books/.yuga-sync/dev1/00000001.json"), (false, true));
        assert_eq!(
            at("/Books/.yuga-sync/dev1/.00000001.json.partial"),
            (false, false)
        );
        assert_eq!(at("/Books/Austen/Emma.epub"), (true, false));
    }

    #[test]
    fn reports_sync_files_written_by_other_devices() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let _watcher = start(
            dir.path(),
            || {},
            move || {
                let _ = tx.send(());
            },
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}

        crate::sync_files::write(dir.path(), "dev2/00000001.json", b"[]").unwrap();
        rx.recv_timeout(Duration::from_secs(10))
            .expect("no sync change reported");
    }

    #[test]
    fn reports_a_book_added_in_a_subfolder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("Austen")).unwrap();
        let (tx, rx) = mpsc::channel();
        let _watcher = start(
            dir.path(),
            move || {
                let _ = tx.send(());
            },
            || {},
        )
        .unwrap();
        // FSEvents can report events from just before the watch began: let them pass.
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}

        std::fs::write(dir.path().join("Austen/Emma.epub"), b"book").unwrap();
        rx.recv_timeout(Duration::from_secs(10))
            .expect("no change reported");
    }

    #[test]
    fn stays_quiet_about_hidden_files() {
        let dir = tempfile::tempdir().unwrap();
        let (tx, rx) = mpsc::channel();
        let _watcher = start(
            dir.path(),
            move || {
                let _ = tx.send(());
            },
            || {},
        )
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}

        std::fs::write(dir.path().join(".DS_Store"), b"x").unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_err());
    }
}
