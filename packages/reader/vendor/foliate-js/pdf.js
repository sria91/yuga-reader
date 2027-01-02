// Yuga Reader: replaces foliate-js's pdf.js, which needs pdf.js copied into
// vendor/pdfjs. Ours is ../../src/pdf.ts, with pdfjs-dist (ADR-0015).
export { makePDF } from '../../src/pdf.ts'
