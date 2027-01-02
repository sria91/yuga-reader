# ADR-0015: PDF books

- **Status:** Accepted; amends ADR-0003
- **Date:** 2027-01-02

## Context

Yuga read only EPUB, and PDF was a v1 non-goal. Real library folders hold PDFs beside their
EPUBs: papers, scans, manuals, and the PDF edition of a book Calibre also has as an EPUB.
Users want them to be books like any other: found by a scan, with details and a cover,
readable, with a reading position, highlights, notes, bookmarks, search, reading aloud,
export and sync.

## Decision

- **Each file is its own book.** An EPUB and a PDF of one work are two books, each with its
  own position, annotations and cover, and a PDF is marked "PDF" in the library. Only books
  of the same format can be duplicates of one another. The library's Show menu can show the
  EPUB books or the PDF books alone.
- **A scan finds `.pdf` as it finds `.epub`**, in any case, on every platform. Calibre books
  in both formats give two books; the PDF's Calibre key is the book's UUID with `:pdf` after
  it. `books.format` (migration 0006) says which format a book is. It is scanned, not synced.
- **Details come from the Rust core**, on every platform (native and WASM), with `lopdf`
  (default features off). It reads the Info dictionary (title, authors split on `;` and `&`,
  subject as the description) and the page count, without loading the whole document.
  Placeholder titles (`Untitled`, `Microsoft Word - …`, file names) are dropped, and the
  file's name is the title. A file starting `%PDF-` in its first KiB is a PDF.
- **Covers are drawn in the app from page 1**, with pdf.js, in the background after a scan
  and after the library opens, one book at a time, each tried once a session. A drawn cover
  isn't an edit: it doesn't change the book's changed time, and a cover chosen meanwhile wins.
  If pdf.js can't draw a PDF, the book keeps the placeholder.
- **Reading uses pdf.js (`pdfjs-dist`, pinned) through foliate-js's fixed layout.** Our
  `src/pdf.ts` replaces foliate's upstream `pdf.js` module, with the same book shape: a
  PDF's pages are the sections of a pre-paginated book, shown one at a time.
  - Each page is drawn on a canvas, with pdf.js's text layer over it, made once per page and
    updated on zoom, so ranges in it stay valid. Links inside the PDF go to their page;
    others are external links, as in an EPUB.
  - The page document has the books' CSP (no scripts, no network), and pdf.js runs no PDF
    JavaScript (`enableScripting: false`, `isEvalSupported: false`, no XFA).
  - Patch 0002 to `fixed-layout.js` gives each page an overlay (highlights, search marks,
    the sentence read aloud), reports a range for the page shown, and adds the next or
    previous section and showing a range, as the paginator has.
  - pdf.js's data files (character maps, standard fonts, image decoders) are copied to
    `/pdfjs/` by a Vite plugin (`@yuga/reader/vite-plugin`) and fetched only when a PDF
    needs one. The PWA caches them once fetched.
- **Positions are CFIs.** Page `i` (from 0) is the section CFI `/6/{2(i+1)}`, and a highlight
  is a range into that page's text layer. They are ordinary `epubcfi(...)` strings, so
  annotations, bookmarks, sync and export work unchanged. Export adds the page: `page` in
  JSON, "p. N" in Markdown.
- **Pages are numbered as the PDF numbers them.** Where a PDF has page labels (roman
  numerals for the front matter, "1" where the text begins), the reader shows them first:
  "Page xii (14 of 340)", else "Page 14 of 340". Go to page takes a printed number first,
  then a count from 1. Export gives the printed number ("p. xii") for a book exported while
  open, and JSON keeps the count as `page` beside it as `pageLabel`; the library's export,
  which doesn't open each PDF, counts from 1.
- **The reader shows the page**, which goes to a page when clicked. For a fixed-layout
  book, the settings offer Zoom (Fit page, Fit width, or 50–400%; `+` and `-` keys) instead
  of the text settings. Zoom is a reader setting like the others, not kept per book.
- **Darken pages is an option**, off by default, shown in the dark and sepia themes. It
  applies pdf.js's own high-contrast filter, dark ink to the theme's text colour and paper to
  its background, as a CSS filter over the drawn page: pdf.js's `pageColors` applies it with
  the canvas `filter`, which WebKit doesn't support. It recolours the whole page, pictures
  too, so it stays off until asked for.
- **A scanned PDF has no text**: it can be read, bookmarked and kept in place, but there is
  nothing to select, search or read aloud. The reader says so when it opens.

## Consequences

- The core's WASM is about 2 MB bigger with `lopdf`, past Workbox's default precache limit
  (raised to 4 MiB). pdf.js (its module and worker) loads only when a PDF is opened or a
  cover drawn.
- The app's CSP allows `'wasm-unsafe-eval'` scripts and `blob:` workers, for pdf.js's
  worker and decoders.
- Highlights in a PDF depend on pdf.js's text layer. A newer pdf.js could split text
  differently, and a highlight's CFI may then find other text; the reader finds its quote
  again, as for an EPUB that changed.
- Forms, PDF annotations other than links, and two pages side by side aren't supported.
