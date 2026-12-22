-- 0002_library_folder: books are read in place from one library folder
-- (docs/adr/0003-library-folder.md), not copied into app storage.
--
-- file_path   now the path relative to the library folder, for display.
-- file_ref    what the platform needs to read the file (opaque; see LibrarySource).
-- file_mtime  milliseconds since the epoch; with file_size, lets a rescan skip unchanged files.
-- missing_at  set when a scan no longer finds the file. The row, its reading position and its
--             annotations stay, and come back if a file with the same content_hash turns up.

ALTER TABLE books ADD COLUMN file_ref TEXT;
ALTER TABLE books ADD COLUMN file_mtime INTEGER;
ALTER TABLE books ADD COLUMN missing_at TEXT;

CREATE UNIQUE INDEX books_file_ref ON books (file_ref) WHERE missing_at IS NULL;

-- Books imported before this change live in app storage, not in any folder: hidden until the
-- same file is found in the library folder.
UPDATE books SET missing_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
