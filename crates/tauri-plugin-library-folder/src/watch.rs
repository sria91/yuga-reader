//! Desktop: watching the library folder for changes, so books added, removed
//! or renamed in Finder, Explorer or a file manager show up without a rescan.
//!
//! The watcher only says that something changed, not what: the app rescans,
//! which reads only new or changed files. Events about hidden files (such as
//! `.DS_Store`) and reads are ignored, and a burst of events (a folder of books
//! being copied in) is reported at most once per [`THROTTLE`]: the app waits
//! for the folder to go quiet before it rescans.

use std::path::{Component, Path, PathBuf};
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

/// The shortest time between two reports.
pub const THROTTLE: Duration = Duration::from_millis(250);

/// Watches `root` and everything under it until the returned watcher is dropped.
pub fn start(
    root: &Path,
    on_change: impl Fn() + Send + 'static,
) -> notify::Result<RecommendedWatcher> {
    // Events name canonical paths (on macOS, /private/var rather than /var).
    let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let roots = [root.to_path_buf(), canonical];
    let mut last: Option<Instant> = None;
    let mut watcher = notify::recommended_watcher(move |event: notify::Result<Event>| {
        // An error (such as dropped events) may hide a change: report it too.
        if event.is_ok_and(|e| !is_relevant(&roots, &e)) {
            return;
        }
        if last.is_some_and(|at| at.elapsed() < THROTTLE) {
            return;
        }
        last = Some(Instant::now());
        on_change();
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

/// Whether `event` could change what a scan finds.
pub fn is_relevant(roots: &[PathBuf], event: &Event) -> bool {
    if matches!(event.kind, EventKind::Access(_)) {
        return false;
    }
    // No paths: the backend lost track (e.g. a rescan flag). Assume a change.
    event.paths.is_empty() || event.paths.iter().any(|p| !is_hidden(roots, p))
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
    fn reports_a_book_added_in_a_subfolder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("Austen")).unwrap();
        let (tx, rx) = mpsc::channel();
        let _watcher = start(dir.path(), move || {
            let _ = tx.send(());
        })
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
        let _watcher = start(dir.path(), move || {
            let _ = tx.send(());
        })
        .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        while rx.try_recv().is_ok() {}

        std::fs::write(dir.path().join(".DS_Store"), b"x").unwrap();
        assert!(rx.recv_timeout(Duration::from_secs(2)).is_err());
    }
}
