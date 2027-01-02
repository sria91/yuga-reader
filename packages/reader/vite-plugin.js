// A Vite plugin for apps that use @yuga/reader: pdf.js's data files (character maps
// for CJK text, the standard fonts, image decoders), served at /pdfjs/ in dev and
// copied there in the build. pdf.js fetches one only when a PDF needs it
// (src/pdfAssets.js).
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const KINDS = ['cmaps', 'standard_fonts', 'wasm'];
const NAME = /^[\w.+-]+$/;

export function pdfjsAssets() {
  const root = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
  const files = () =>
    KINDS.flatMap((kind) => readdirSync(join(root, kind)).map((name) => ({ kind, name })));
  return {
    name: 'yuga:pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const [, kind, name] = /^\/pdfjs\/([^/]+)\/([^/?]+)/.exec(req.url ?? '') ?? [];
        if (!kind || !KINDS.includes(kind) || !NAME.test(name)) return next();
        try {
          const bytes = readFileSync(join(root, kind, name));
          res.setHeader('Content-Type', 'application/octet-stream');
          res.end(bytes);
        } catch {
          next();
        }
      });
    },
    generateBundle() {
      for (const { kind, name } of files())
        this.emitFile({
          type: 'asset',
          fileName: `pdfjs/${kind}/${name}`,
          source: readFileSync(join(root, kind, name)),
        });
    },
  };
}
