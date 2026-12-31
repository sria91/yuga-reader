# ADR-0005: Removing and archiving books never touches their files

- **Status:** Accepted; amended by ADR-0014 (deleting removed books from the disk)
- **Date:** 2026-12-23

## Context

Phase 2 adds deleting and archiving books, and finding duplicates. Since ADR-0003 the books
are the user's own files, read in place, and Yuga only has read access to the folder.

Deleting a book could also delete its file. That would need write access on every platform,
and it would behave differently on each one:

- Desktop has a Trash.
- Android's Storage Access Framework deletes for good.
- iOS file providers may or may not support a trash.
- Safari and Firefox can't write to a picked folder at all.

## Decision

- **"Remove from library" is Yuga's alone.** It sets the existing `books.deleted_at`. The file
  stays in the folder, untouched, and Yuga never asks for write access.
- **A removed book stays removed.** The scan still follows its file, matched by content hash
  as for any book, so a rescan, a move or a rename never adds it back. Its reading position,
  edits and collection memberships are kept.
- **Restoring a removed book** clears `deleted_at`. It comes back exactly as it was. Removed
  books are listed under Show: Removed while their file is in the folder. They can't be opened
  or edited until they are restored, and scans don't report them.
- **Archiving** sets the new `books.archived_at` (migration 0003). An archived book leaves the
  library, its collections and search, but stays under Show: Archived, where it can be read
  and edited, with its progress. A rescan keeps it archived.
- **Possible duplicates** are books with the same title and set of primary authors, compared
  without case, accents, punctuation or a leading English article. Show: Possible duplicates
  lists them group by group; the user removes or archives the copies they don't want.
  Copies of exactly the same file were already one book (by content hash).

## Consequences

- Freeing disk space means deleting the file outside Yuga. Once the file is gone, the
  removed book no longer appears anywhere in Yuga.
- Duplicate detection needs no new data and works on books already scanned. It misses
  copies whose titles differ, such as a subtitle added in one of them. Matching on the EPUB's
  identifier (ISBN or UUID) would catch those, but it would need the identifier stored, and
  every existing book read again once.
- Sync (Phase 4) carries removal as the soft delete it already planned for, and archiving as
  an ordinary column change.
