# Vendored foliate-js

- Upstream: https://github.com/johnfactotum/foliate-js (MIT, see `LICENSE`)
- Commit: `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01)

Files are copied **unmodified**, except:

- `paginator.js` has one local patch, `patches/0001-paginator-disconnect-resize-observers.patch`.
  Upstream's `destroy()` unobserves `this` while the observer watches `#container`, so closing a
  book throws `Cannot destructure property 'documentElement' from null` (WebKit) or
  `this.document is null` (Firefox) from a queued resize. Reapply it after updating
  (`patch -p1 < patches/0001-…`), or drop it once upstream fixes this.
- `fixed-layout.js` has one local patch, `patches/0002-fixed-layout-pages-as-sections.patch`, for PDF
  pages (and fixed-layout EPUBs): each page gets an overlay once drawn (highlights, search marks, the
  sentence read aloud), `getContents()` gives each page's index and overlay, `nextSection`,
  `prevSection` and `scrollToAnchor` exist as the paginator has them, a page turn waits until the
  page is drawn, and `scale` is the zoom drawn (to zoom in from a fit). Reapply it after updating.
- `pdf.js` only re-exports `../../src/pdf.ts`. Upstream's imports pdf.js copied into `vendor/pdfjs`;
  ours uses `pdfjs-dist`, keeps each page's text layer across zooms, and adds the book CSP, search
  documents and page colours (ADR-0015).
- Not copied: `vendor/pdfjs/`, `ui/`, `tests/`, `reader.html`, `reader.js`, `opds.js`, `dict.js`,
  `footnotes.js`, `quote-image.js`, `uri-template.js`, and build/lint config. Nothing in the
  copied files imports them.

Do not edit these files. Changes in behaviour belong in `../../src` (for example, the
content-security transform in `src/sanitize.ts`). To update, copy the same file list from a
new commit and update the commit above.
