import type { Plugin } from 'vite';

/** Serves pdf.js's data files at /pdfjs/ in dev and copies them there in the build. */
export function pdfjsAssets(): Plugin;
