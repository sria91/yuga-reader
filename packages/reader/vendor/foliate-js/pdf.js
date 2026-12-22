// Yuga Reader: stub replacing foliate-js's pdf.js, which pulls in 13 MB of
// pdf.js (vendor/pdfjs). PDFs are out of scope for v1 (docs/DEVELOPMENT_PLAN.md §1).
export const makePDF = async () => {
  throw new Error('PDF files are not supported');
};
