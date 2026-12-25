# ADR-0010: Annotations export as Markdown and JSON, handed over the platform's way

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Phase 3 exports annotations to Markdown and JSON, for one book or the whole library. A file
the app makes has to reach the reader differently on each platform: browsers download, the
desktop has Save dialogs, and iOS and Android hand files to other apps through a share sheet.

## Decision

- **Where:** the reader's Notes panel exports its book (Markdown, JSON, or Markdown copied to
  the clipboard). The library's More menu exports every book with annotations: a zip of one
  Markdown file a book, or one JSON file. Removed books are left out; books gone from the
  folder are kept, as their annotations are.
- **Markdown, to read:** a heading for the book, its authors, a count, then each highlighted
  passage as a quote, with its styles and note, and the bookmarks at the end. A passage with
  several styles (ADR-0007) is one entry. Text that would start a Markdown block is escaped.
- **JSON, to keep:** `{ format: "yuga-reader-annotations", version: 1, exportedAt, books }`,
  each book with its title, authors and annotations: kind, text, CFI, styles, note, created
  and changed. The version is there for an import to read later exports by.
- **Names:** "Title - First author.md" (or `.json`); the library's "Yuga Reader annotations
  YYYY-MM-DD". Characters file systems refuse become "-", in the app and again natively.
- **Handing over, through `exportFile`:** a download on the web; natively
  `tauri-plugin-export`, which takes the bytes as base64 (the same on every platform, Android's
  JSON-only bridge too; exports are small). Desktop shows a Save dialog and writes the file
  beside its target, then moves it over. iOS and Android write it to the app's cache
  (`exports/`, emptied each time) and open the share sheet. Android lends it through a
  FileProvider limited to that folder.
- The zip is written by the app (stored, not compressed; UTF-8 names): no dependency for a
  folder of text files.

## Consequences

- Android doesn't report whether a file was shared, so the app assumes it was.
- Importing annotations back is not offered yet; the JSON format allows for it.
