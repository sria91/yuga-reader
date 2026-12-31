# ADR-0014: Removed books and duplicate copies can be deleted from the disk

- **Status:** Accepted; amends ADR-0005
- **Date:** 2026-12-31

## Context

ADR-0005 kept removing a book to Yuga alone: the file stays in the folder, and freeing disk
space meant deleting it outside Yuga. Yuga only read the folder then. Since ADR-0012 and
ADR-0013 it writes the folder's `.yuga-sync` folder on every platform but Firefox and Safari,
so deleting a book's file no longer needs any new access.

Users want to free the space from within Yuga, for good: "completely deleted from the disk".

## Decision

- **Only removed books can be deleted.** Under Show: Removed, the selection bar offers
  "Delete from disk…", after Restore. A dialog asks first and says it can't be undone.
  Deleting is a second, deliberate step, so a book is never deleted by mistake from the
  library.
- **The file is deleted for good**, not moved to a Trash, the same on every platform:
  - desktop: `std::fs::remove_file` (`walk::delete_book`);
  - Android: `DocumentsContract.deleteDocument`;
  - iOS: a coordinated `FileManager.removeItem`;
  - Chromium: `FileSystemDirectoryHandle.removeEntry`.

  Firefox and Safari can't write a picked folder, so they don't offer it.

- **Only a file the scan could list is deleted**: a name ending in `.epub`, with no hidden
  part on the way (so never `.yuga-sync`). On desktop, iOS and the web it is also never a
  symlink, and never a file behind a symlink that leads out of the folder. On Android the tree
  URI keeps the document inside the folder. A file that is already gone counts as deleted.
  The file of a book that another book in the library shares is kept.
- **Then the book is forgotten**, as tidying up forgets missing books (ADR-0013): its details,
  reading state, annotations, sessions and cover go. What sync knows of it waits, as for a
  book this device never had.
- **Duplicate copies a scan finds can be deleted too.** A scan leaves out a file with the
  same bytes (content hash) as a book already in the library, and its result now lists them
  and stays until closed. "Delete the copy from disk…" (or "Delete N copies…") asks first,
  then deletes only exact copies:
  - each copy is read again, and deleted only if it still has the book's content hash;
  - the book's own file is never deleted;
  - nothing else changes in the library.

  A second file of one Calibre book is not an exact copy. It is listed, but never deleted.

- **A file that can't be deleted** (a read-only folder, an Android folder picked without
  write access) leaves its book removed. The bar names the book and the reason.

## Consequences

- Deleting reaches every device that shares the folder: the file is gone there too, so their
  scans find the book missing, and tidying up drops it.
- If the same file is ever added again, its waiting data comes back with it, including its
  removal: it shows under Show: Removed until restored.
- A Calibre library keeps the book's folder (`metadata.opf`, `cover.jpg`) and still lists the
  book in `metadata.db`; Yuga never writes Calibre's files. The dialog says to remove it in
  Calibre too.
