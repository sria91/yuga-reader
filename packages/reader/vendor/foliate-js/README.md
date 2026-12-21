# Vendored foliate-js

- Upstream: https://github.com/johnfactotum/foliate-js (MIT, see `LICENSE`)
- Commit: `78914aef4466eb960965702401634c2cb348e9b1` (2026-05-01)

Files are copied **unmodified**, except:

- `paginator.js` has one local patch, `patches/0001-paginator-disconnect-resize-observers.patch`.
  Upstream's `destroy()` unobserves `this` while the observer watches `#container`, so closing a
  book throws `Cannot destructure property 'documentElement' from null` (WebKit) or
  `this.document is null` (Firefox) from a queued resize. Reapply it after updating
  (`patch -p1 < patches/0001-…`), or drop it once upstream fixes this.
- `pdf.js` is a stub. The real one imports `vendor/pdfjs` (13 MB), and PDFs are out of scope for v1.
- Not copied: `vendor/pdfjs/`, `ui/`, `tests/`, `reader.html`, `reader.js`, `opds.js`, `dict.js`,
  `footnotes.js`, `quote-image.js`, `uri-template.js`, and build/lint config. Nothing in the
  copied files imports them.

Do not edit these files. Changes in behaviour belong in `../../src` (for example, the
content-security transform in `src/sanitize.ts`). To update, copy the same file list from a
new commit and update the commit above.
