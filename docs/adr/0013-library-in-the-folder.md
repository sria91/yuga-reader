# ADR-0013: The library lives in the library folder

- **Status:** Accepted; amends ADR-0002 (storage) and ADR-0012 (sync)
- **Date:** 2026-12-31

## Context

Until now each device kept its library in app storage: a SQLite database (`yuga.db`, OPFS
on the web) and a folder of cover thumbnails. The library folder held only the books and,
since ADR-0012, each device's sync change files in `.yuga-sync/<device>/`. A large library
is about 35 MB of database and 200 MB of covers per device.

Readers asked for nothing to be stored in the app: the library's data should be in the
library folder, which their cloud drive already keeps and backs up.

## Decision

### What lives where

- **In the app:** access to the folder (as before: a path, a bookmark, a tree URI or a
  handle) and this device's sync id: `<app data>/device.json` natively, `localStorage` on
  the web. Nothing else of the library.
- **In the system's cache folder** (natively, `cover_cache.rs`): copies of covers once read
  or written, so scrolling doesn't read them from the folder again, which on a cloud drive is
  a download each. Never the only copy: the system may empty it at any time, and then covers
  are read from the folder again. The web reads a folder on the computer, so it keeps none.
- **In `.yuga-sync/<device>/`**, written only by that device:
  - its change files, as in ADR-0012;
  - `library.json`, a snapshot of its library: every table except the search index (rebuilt
    from the books) and the database's own bookkeeping, as
    `{ v, schema, device, own, tables: { name: { columns, rows } } }`. Sync's own tables are
    in it, so merging carries on where it left off; `own` is the device's last change file
    when it was written;
  - `covers/<file>`, its cover thumbnails. Read by name, never listed.

### Opening (`library/open.ts`, `LibraryGate`)

The database is in memory, made afresh each time the app opens it. At start, once the
folder can be read, the snapshot is loaded into it (migrated from its schema first, with
sync's triggers muted), then the change files written since are read, every device's from
where the snapshot's cursor left them and this device's own from after `own`. Merging is
idempotent, so reading a file twice changes nothing. Without a snapshot, the change files
alone rebuild what sync carries, and a scan the rest, unless another device's library can be
copied (below).

Until the library is open the app shows "Opening your library…" and nothing that reads it.
A folder that can't be read (a cloud drive offline) leaves it there, with Try again.
Choosing another folder opens that folder's library, then scans it.

### Starting from another device's library (`copyLibrary` in `library/folderLibrary.ts`)

A scan records whether it saw the whole folder: not stopped, every folder listed, every
new file downloaded (the `last-scan` setting). `about.json` carries it as `scanned`.

A device without a snapshot of its own starts from a copy of another device's library
instead of reading every book again: the most recent one whose last scan was `complete`.
A partial scan is never copied, and neither is a snapshot from a newer Yuga or one that
can't be read. What was the other device's alone goes:

- its place in sync: the cursor is kept, with its own files read from after its snapshot;
- its clock, which now carries this device's id;
- its changes not yet sent, which it sends itself;
- its `last-scan`;
- where it found the files. Books keep their paths. Their refs stay where refs are paths
  (`LibrarySource.refsArePaths`), and are cleared on Android, where they are document ids.
  Their times are cleared too.

The scan that follows finds each book by path. It takes a book's details as read when its
file is the same size, so the scan opens only changed or new files.

Covers are read from the other device's folder (the `copied-from` setting) until a
background copy after opening brings them into this device's own folder. On a read-only
folder they are only read from there.

### Saving

- **Changes sync carries** go out in change files, checked for every 5 seconds (it was a
  minute): they are now where the change is kept.
- **The snapshot** is saved 3 seconds after a change sync doesn't carry (a scan, a Calibre
  import, the library view, a cover, a book found gone); once 500 changes have gone out or
  come in since the last save, so a start has few files to read; when the app goes to the
  background, if either is waiting; and with Sync now. It is read in one statement, so it is
  consistent with itself. Changes not yet sent are in it as still to send.

A crash loses at most the changes of the last few seconds.

### Read-only folders

Firefox and Safari read the folder as picked files: the library opens from them, changes
stay in memory, and a notice says they last until the page closes. Sync is off there.

### Moving an existing library, once

A database still in app storage is opened instead of the empty one. Once the folder can be
written, the app sends its changes, copies its covers, saves its snapshot, reads the
snapshot back and checks every table's row count, and only then deletes the database and
covers, and opens the library from the folder. If anything fails nothing is deleted, and the
next start tries again. Where the folder can't be written, the old library keeps being used.

### Cleaning up (`library/cleanup.ts`, More → Clean up sync folder…)

Each device also writes `<device>/about.json` (its system and when it last saved), so the
dialog can tell devices apart.

- **Tidy up** this device's folder: books no longer in the library folder (`missing_at`)
  are dropped from its library with their reading state, annotations, sessions and covers;
  what sync knows of them stays in `sync_fields`, listed in `sync_waiting` as for a book the
  device never had, so other devices keep it and a scan that finds the book again brings it
  back whole. Then its change files are compacted into one, and covers no book uses are
  removed.
- **Forget** a device no longer used: only once every one of its change files has been read
  here. Its values that still stand are written into this device's change files, and this
  device carries them from then on (`sync_meta.adopted`; compaction keeps them), so no other
  device misses them. Then its folder is removed, covers and all, and the snapshot saved. A
  forgotten device that is in fact still used rebuilds from the change files and a scan.

## Consequences

- The app's data is the folder's: backed up, and the same library on reinstalling.
- Start-up reads the snapshot (about 15 MB of JSON for 16,000 books) on every start.
- Each device writes a few extra files in `.yuga-sync`; covers are many small files.
- A cloud drive that is offline at start keeps the library closed until it is back.
