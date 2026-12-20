# EPUB test corpus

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
