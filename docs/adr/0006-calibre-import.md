# ADR-0006: Books in a Calibre library come from its metadata.db

- **Status:** Accepted
- **Date:** 2026-12-23

## Context

Many readers already keep their books in Calibre. A Calibre library is a folder: a
`metadata.db` (SQLite) beside `Author/Title (id)/` folders that hold each book's files and
its `cover.jpg`. Since ADR-0003 Yuga reads the books in one folder in place, so a Calibre
library can already be Yuga's library folder. What Yuga lacks is what the user has curated in
Calibre: corrected titles and authors, series, tags, descriptions and covers. Calibre doesn't
always write these back into the EPUB files.

The choices were to follow Calibre on every scan, or to copy its details when asked. Following
it would overwrite edits made in Yuga (ADR-0004) on each scan.

Reading every EPUB to add it is also slow for a Calibre library kept in a cloud folder
(OneDrive, iCloud Drive, Dropbox): each file the scan opens has to download first, though
Calibre's `metadata.db` already holds the details the scan would read from it.

## Decision

- **The scan adds a Calibre library's books from `metadata.db`, without reading them.** When a
  new or changed EPUB is one Calibre lists, the scan takes Calibre's details for it, and reads
  only its `cover.jpg`. The book's file is read when it is opened, as any book's is. Files
  Calibre doesn't list are read as before. If `metadata.db` can't be read, the scan reports it
  and reads the books instead.
- **Calibre's id stands in for the content hash** of a book added this way:
  `calibre:<books.uuid>`. A book Calibre moves (it renames folders after title or author
  edits) is found again by it, keeping its reading position and edits. A changed file that
  Calibre lists is still the same book (Calibre rewrites files when it embeds details in
  them), so it is not read either. A file that Yuga had already read keeps its real hash.
- **Import refreshes books already in Yuga, by hand:** "Import from Calibre", in the library header.
  It is offered on desktop when the library folder is a Calibre library, or holds some up to
  two folders down. Calibre runs only on desktop, so the plugin doesn't look for libraries on
  iOS and Android, and the web has no import.
- **Books are matched by path.** Calibre's `books.path` and `data.name` give each EPUB's path,
  which is compared with the path the scan recorded (ignoring case and Unicode form). Calibre
  books that Yuga hasn't scanned are counted and left alone.
- **Calibre's details replace Yuga's.** The title, primary authors, series and number, tags,
  description and publisher are copied, and edits made in Yuga are overwritten. Details Calibre
  leaves empty are kept, as are its "Unknown" placeholders. `cover.jpg` becomes the cover,
  thumbnailed like any other. Descriptions, which Calibre keeps as HTML, are stored as plain
  text.
- **Calibre's library is only read.** `metadata.db` is opened read-only by the plugin's own
  rusqlite connection, on desktop only, and is never written. Yuga's database doesn't record
  where details came from.
- **Ratings, read status and custom columns aren't imported.** Yuga has nowhere to keep them
  yet.

## Consequences

- Books added from Calibre have no real content hash, so the same EPUB found both in a Calibre
  library and elsewhere in the folder counts as two books (Possible duplicates still pairs
  them by title and authors). Their layout (reflowable or fixed) is unknown and recorded as
  reflowable; nothing depends on it yet.
- Edits made in Calibre later show up only after importing again, and that import overwrites
  the matched books' Yuga edits.
- A Calibre library outside the library folder can't be imported. Its books couldn't be read
  in place there anyway.
- Details are written in batches of 200 books per transaction, and covers one at a time, with
  progress shown. The import can be stopped between batches or covers; what it has done is
  kept, and importing again finishes it.
