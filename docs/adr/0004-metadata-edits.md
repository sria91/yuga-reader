# ADR-0004: Metadata edits are kept by Yuga, not written into books

- **Status:** Accepted
- **Date:** 2026-12-22

## Context

Phase 2 lets people fix a book's title, authors, series, tags and cover. Since ADR-0003 the
books are read in place from the user's own folder, so an edit could either live in Yuga's
database or be written back into the EPUB file.

Writing into the file would let other apps (Calibre, Apple Books) see the change, but:

- Every platform would need write access to the folder. Android and iOS would have to ask for
  it, and Safari and Firefox cannot write to a picked folder at all.
- Rewriting a ZIP in place risks damaging a book the user owns.
- An edited file has a new content hash, so the scan would have to recognise it as the same book.

## Decision

- **Edits live in the library database only.** `updateBook` rewrites the book's rows (`books`,
  `book_authors` for the `aut` role, `book_series`, `book_tags`) and its `books_fts` row. The
  EPUB file is never opened for writing.
- **The file's metadata is read once,** when a scan first adds the book. Later scans match
  the book by content hash and only update where it is, so edits survive moves, renames and
  rescans, and a book that goes missing comes back with them.
- **A replacement cover** is thumbnailed like a scanned one and stored as
  `covers/<book id>.<stamp>.jpg`. A new name each time keeps the grid's cover cache honest, and
  the old file is removed.
- **Only primary authors are edited.** Other contributors from the file (editors,
  translators) are kept.
- **Names no book uses** (authors, series, tags) are deleted on save, so suggestions stay
  clean. Tags match case-insensitively: a new "sci-fi" reuses an existing "Sci-Fi".

## Consequences

- Other apps don't see Yuga's edits, and Yuga doesn't see later metadata changes made to the
  file by other apps.
- A file whose content changes (for example, re-saved by Calibre) has a new hash, so it is a
  new book to the scan, and the old row is hidden with its edits and reading position. That was
  already true before this decision; recognising a changed file as the same book is future work.
- Sync (Phase 4) carries edits as ordinary row changes.
