/** The pdf.js worker module's URL. */
export const workerUrl: string;
/** pdf.js's text and annotation layer styles (vendor/pdfjs/layers.css). */
export const layersCss: string;
/** A pdf.js data file's bytes: a character map, a standard font or an image decoder. */
export function pdfAsset(kind: 'cmaps' | 'fonts' | 'wasm', name: string): Promise<Uint8Array>;
