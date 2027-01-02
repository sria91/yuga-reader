# pdf.js layer styles

`layers.css` is the text-layer and annotation-layer part of pdf.js's
`web/pdf_viewer.css` (Apache-2.0), from `pdfjs-dist` at the version in
`packages/reader/package.json`: lines 885–1414 of that file at 5.5.207. The
rest of that stylesheet is pdf.js's own viewer, which Yuga doesn't use.

Each PDF page document inlines it (`src/pdf.ts`), as foliate-js's upstream
`pdf.js` inlines pdf.js's `text_layer_builder.css` and
`annotation_layer_builder.css`. After updating `pdfjs-dist`, copy the same
rules again: from the first `.textLayer{` rule to the last rule before the
`:root` that starts the XFA layer.
