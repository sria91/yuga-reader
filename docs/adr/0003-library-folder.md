# ADR-0003: The library is a folder, read in place

- **Status:** Accepted
- **Date:** 2026-12-22
- **Partly supersedes:** ADR-0002 (book files in app storage under `books/`)

## Context

Phase 1 copied every book into app storage: the Import button, drag and drop, and the share sheet
or "Open with" all made a private copy under `books/<id>.epub`. People who already keep their books
in a folder (often synced, often thousands of files) don't want a second copy that drifts from the
first. They want to point the reader at that folder.

## Decision

- **One library folder, read in place.** The user picks a folder. The app scans it recursively
  for EPUBs and reads them where they are; no book file is copied into app storage. Import, drag
  and drop, and share / "Open with" are removed.
- **`LibrarySource` on the `PlatformAdapter`** (`folder`, `pick`, `access`, `reconnect`, `list`,
  `read`) replaces the `books/` storage area and the inbox. The adapter owns the folder choice:
  only its `pick()` (the OS folder picker) changes it, so the webview cannot point reads at other
  files.
- **Per platform:**
  - **Desktop:** a path, kept in `library-folder.json`.
  - **iOS:** a security-scoped bookmark.
  - **Android:** a persisted Storage Access Framework tree URI.
  - **Web:** a File System Access handle in IndexedDB (Chromium). Firefox and Safari get an
    `<input webkitdirectory>` snapshot for the current visit.
  - The native code is `crates/tauri-plugin-library-folder`.
- **The scan is written once** (`scanLibrary` in `apps/app/src/library/library.ts`). Unchanged
  files (same `file_ref`, size and mtime) are not read. New or changed files are hashed, and a
  known hash moves or restores its existing book row.
- **Missing books are hidden, not deleted** (`books.missing_at`). Their reading position,
  annotations and cover stay. A file with the same content found later restores them, under any
  name and in any subfolder.
- **Covers are still cached** in app storage (`covers/`): extracting them from every book on
  each library render would be too slow.
- **The scan runs** after choosing or changing the library folder, and otherwise only by
  hand: on Rescan, or "Scan for books" in an empty library. Not on app start or when the
  folder's contents change: a folder a cloud drive keeps in step changes often, and scanning
  it on its own surprised the reader. (Amended; the first version also scanned on start, and
  later on changes to the folder's contents.)

## Consequences

- The library depends on the folder staying reachable. An unplugged drive or a revoked
  permission shows as a scan error or an "allow access again" prompt, not as lost books.
- Firefox and Safari can't keep folder access between visits: the folder must be chosen
  again each time. Reading positions and covers still persist.
- Native reads of large books go through a temporary copy on mobile (plugin results are JSON);
  desktop reads directly.
- A sandboxed Mac App Store build would need security-scoped bookmarks on macOS too.
- Books imported before this change are hidden by migration 0002. They come back, with their
  reading position, when the same file is found in the folder. The old copies in `library/books/`
  are left on disk; removing them is a later cleanup.
