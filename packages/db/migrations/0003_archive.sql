-- 0003_archive: archiving a book, and removing it from the library, without touching its file
-- (docs/adr/0005-remove-and-archive.md).
--
-- archived_at  set when the user archives a book: it leaves the library and its collections
--              but stays under Show: Archived, with its reading position.
--
-- Removing a book from the library sets the existing deleted_at. A removed book's file is still
-- tracked by the scan, so a rescan never adds it back, and restoring it clears deleted_at.

ALTER TABLE books ADD COLUMN archived_at TEXT;
