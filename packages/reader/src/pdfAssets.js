/* global URL, location, fetch -- runs in the browser */
// Where pdf.js's worker and data files are. The worker is a Vite asset; the data
// files (character maps for CJK text, the standard fonts, image decoders) are at
// /pdfjs/, put there by vite-plugin.js, and fetched only when a PDF needs one.
// Plain JavaScript: `?url`, `?raw` and `import.meta.env` are Vite's, which this
// package's type-checking doesn't know.
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import layersCss from '../vendor/pdfjs/layers.css?raw';

export { layersCss, workerUrl };

const DIRS = { cmaps: 'cmaps', fonts: 'standard_fonts', wasm: 'wasm' };

export async function pdfAsset(kind, name) {
  if (!/^[\w.+-]+$/.test(name)) throw new Error(`pdf.js has no ${kind} file named ${name}`);
  const url = new URL(`${import.meta.env.BASE_URL}pdfjs/${DIRS[kind]}/${name}`, location.href);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Couldn't load pdf.js's ${name}`);
  return new Uint8Array(await response.arrayBuffer());
}
