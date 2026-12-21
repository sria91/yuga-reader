//! Books handed to the app by the OS ("Open with", the share sheet, a file
//! opened from Files or Finder) wait in `<app data>/inbox` until the frontend
//! imports them. Files arrive whenever the OS delivers them, possibly before
//! the webview is ready, so the inbox is a folder rather than an event.
//!
//! Writers (this module, and `MainActivity.kt` on Android) copy to
//! `<name>.partial` and rename, so a listed file is always complete. Names are
//! `<millis>-<n>-<original name, sanitised>`, which sorts by arrival.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::State;
use tauri::ipc::Response;

use crate::error::{CommandError, CommandResult};

const PARTIAL: &str = ".partial";
const MAX_NAME: usize = 120;

pub struct Inbox {
    dir: PathBuf,
    // Only macOS and iOS hand files over in Rust; Android copies in MainActivity.kt.
    #[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
    counter: AtomicU64,
}

impl Inbox {
    pub fn new(dir: PathBuf) -> Self {
        Self {
            dir,
            counter: AtomicU64::new(0),
        }
    }

    /// Copies `source` into the inbox; returns the inbox name.
    #[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
    pub fn accept(&self, source: &Path) -> io::Result<String> {
        fs::create_dir_all(&self.dir)?;
        let original = source
            .file_name()
            .map(|n| n.to_string_lossy())
            .unwrap_or_default();
        let millis = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or_default();
        let n = self.counter.fetch_add(1, Ordering::Relaxed);
        let name = format!("{millis}-{n}-{}", sanitise(&original));
        let target = self.dir.join(&name);
        let partial = self.dir.join(format!("{name}{PARTIAL}"));
        fs::copy(source, &partial)?;
        crate::durable::persist(&partial, &target)?;
        Ok(name)
    }

    /// Complete files waiting, oldest first.
    pub fn list(&self) -> io::Result<Vec<String>> {
        let entries = match fs::read_dir(&self.dir) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            other => other?,
        };
        let mut names: Vec<String> = entries
            .filter_map(Result::ok)
            .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
            .filter_map(|e| e.file_name().into_string().ok())
            .filter(|n| is_valid_name(n))
            .collect();
        names.sort();
        Ok(names)
    }

    pub fn read(&self, name: &str) -> CommandResult<Vec<u8>> {
        Ok(fs::read(self.resolve(name)?)?)
    }

    pub fn remove(&self, name: &str) -> CommandResult<()> {
        match fs::remove_file(self.resolve(name)?) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    fn resolve(&self, name: &str) -> CommandResult<PathBuf> {
        if !is_valid_name(name) {
            return Err(CommandError::Invalid(format!(
                "invalid inbox name `{name}`"
            )));
        }
        Ok(self.dir.join(name))
    }
}

fn is_valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= MAX_NAME + 40
        && !name.starts_with('.')
        && !name.ends_with(PARTIAL)
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
}

/// A safe file name that keeps as much of the original as is readable.
#[cfg_attr(not(any(target_os = "macos", target_os = "ios")), allow(dead_code))]
fn sanitise(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_start_matches('.');
    let mut out: String = trimmed.chars().take(MAX_NAME).collect();
    while out.ends_with(PARTIAL) {
        out.truncate(out.len() - PARTIAL.len());
    }
    if out.is_empty() {
        "book.epub".into()
    } else {
        out
    }
}

#[tauri::command]
pub fn inbox_list(inbox: State<'_, Inbox>) -> CommandResult<Vec<String>> {
    Ok(inbox.list()?)
}

#[tauri::command]
pub fn inbox_read(inbox: State<'_, Inbox>, name: String) -> CommandResult<Response> {
    inbox.read(&name).map(Response::new)
}

#[tauri::command]
pub fn inbox_remove(inbox: State<'_, Inbox>, name: String) -> CommandResult<()> {
    inbox.remove(&name)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "yuga-inbox-{tag}-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn accepts_lists_reads_and_removes_in_arrival_order() {
        let root = temp_dir("order");
        let inbox = Inbox::new(root.join("inbox"));
        assert_eq!(inbox.list().unwrap(), Vec::<String>::new());

        let a = root.join("Pride & Prejudice.epub");
        let b = root.join("emma.epub");
        fs::write(&a, b"pride").unwrap();
        fs::write(&b, b"emma").unwrap();
        let first = inbox.accept(&a).unwrap();
        let second = inbox.accept(&b).unwrap();

        assert!(first.ends_with("-Pride___Prejudice.epub"), "{first}");
        assert_eq!(inbox.list().unwrap(), vec![first.clone(), second.clone()]);
        assert_eq!(inbox.read(&first).unwrap(), b"pride");
        // The source is copied, not moved: the OS owns it.
        assert!(a.exists());

        inbox.remove(&first).unwrap();
        inbox.remove(&first).unwrap(); // already gone: fine
        assert_eq!(inbox.list().unwrap(), vec![second]);
    }

    #[test]
    fn never_lists_partial_or_hidden_files() {
        let root = temp_dir("partial");
        let dir = root.join("inbox");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("1-0-book.epub.partial"), b"half").unwrap();
        fs::write(dir.join(".DS_Store"), b"").unwrap();
        fs::create_dir_all(dir.join("folder")).unwrap();
        fs::write(dir.join("1-1-ok.epub"), b"ok").unwrap();
        assert_eq!(Inbox::new(dir).list().unwrap(), vec!["1-1-ok.epub"]);
    }

    #[test]
    fn rejects_names_that_escape_the_inbox() {
        let inbox = Inbox::new(temp_dir("escape").join("inbox"));
        for name in [
            "../yuga.db",
            "/etc/passwd",
            "a/b",
            ".hidden",
            "",
            "x.partial",
        ] {
            assert!(inbox.read(name).is_err(), "{name}");
            assert!(inbox.remove(name).is_err(), "{name}");
        }
    }

    #[test]
    fn sanitises_original_names() {
        // Non-ASCII becomes `_`; the import uses the book's own title anyway.
        assert_eq!(sanitise("Война и мир.epub"), "___________.epub");
        assert_eq!(sanitise("..secret.epub"), "secret.epub");
        assert_eq!(sanitise(""), "book.epub");
        assert_eq!(sanitise("a.partial"), "a");
        assert_eq!(sanitise(&"x".repeat(500)).len(), MAX_NAME);
    }
}
