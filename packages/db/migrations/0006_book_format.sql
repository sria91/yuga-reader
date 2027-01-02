-- 0006_book_format: PDF books beside EPUBs (docs/adr/0015-pdf-books.md).
--
-- books.format  what the file is, read from its bytes by a scan: 'epub' or 'pdf'. An EPUB
--               and a PDF of the same work are two books. Like the file's path, it comes
--               from the scan, not from the reader, so it isn't synced.

ALTER TABLE books ADD COLUMN format TEXT NOT NULL DEFAULT 'epub'
  CHECK (format IN ('epub', 'pdf'));
