# EPUB and PDF test corpus

Fixtures for parser, reader and E2E tests (docs/DEVELOPMENT_PLAN.md §6.6).
**Only redistributable content:** public domain, CC-licensed or synthetic.

| Folder          | Purpose                                                             | Runs     |
| --------------- | ------------------------------------------------------------------- | -------- |
| `core/`         | EPUB 2/3, nested TOC, footnotes, images, SVG, tables, MathML, fonts | Every PR |
| `i18n/`         | RTL (Arabic/Hebrew), vertical Japanese, CJK, Indic scripts          | Every PR |
| `fixed-layout/` | Comics, children's books, spreads                                   | Nightly  |
| `edge-cases/`   | Missing metadata, broken OPF, invalid XHTML, huge files             | Nightly  |
| `hostile/`      | Zip bombs, path traversal, scripts, external fetches                | Every PR |

Each `book.epub` sits next to `book.expected.json`:

```json
{
  "title": "Pride and Prejudice",
  "authors": ["Jane Austen"],
  "language": "en",
  "layout": "reflowable",
  "chapters": 61,
  "tocDepth": 1,
  "source": "https://standardebooks.org/...",
  "licence": "Public domain"
}
```

Hostile fixtures also include `"expectError": "<ContainerError variant>"`.

PDF books (ADR-0015) sit beside them the same way, as `book.pdf` and `book.expected.json`:

- `core/synthetic.pdf`: three pages of text in a standard font, an outline, and a link from
  page 1 to page 3;
- `hostile/scanned.pdf`: one page that is an image, with no text;
- `hostile/javascript.pdf`: JavaScript to run on opening, which must never run.

## Generated fixtures

`scripts/make_synthetic.py` writes the synthetic books checked in here, EPUB and PDF.

`scripts/make_large_library.py` writes a large library folder for the performance budgets
(docs/DEVELOPMENT_PLAN.md §6.8). It is not checked in: 5,000 books are about 60 MB.

```sh
python3 packages/test-corpus/scripts/make_large_library.py /tmp/Books-5000 5000
YUGA_PERF_LIBRARY=/tmp/Books-5000 pnpm --filter @yuga/app test:perf
```

The check scans the folder in Chromium, then times a rescan, searches, scrolling and a reload
against the budgets.
