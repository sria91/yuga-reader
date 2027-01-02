/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { pdfjsAssets } from '@yuga/reader/vite-plugin';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Set by `tauri ios dev` / `tauri android dev` so devices can reach the dev server.
const host = process.env.TAURI_DEV_HOST;
const isTauri = Boolean(process.env.TAURI_ENV_PLATFORM);

/** An icon in public/ with its content hash added: browsers, Safari above all,
 * keep a site's icon by URL and seldom fetch it again, so a changed icon needs
 * a changed URL to show. */
function versioned(file: string): string {
  const bytes = readFileSync(new URL(`./public/${file}`, import.meta.url));
  return `${file}?v=${createHash('sha256').update(bytes).digest('hex').slice(0, 8)}`;
}

/** Adds the content hash to the icons index.html links. */
function versionedIcons(): Plugin {
  return {
    name: 'yuga:versioned-icons',
    transformIndexHtml: (html) =>
      html.replace(
        /(<link rel="(?:icon|apple-touch-icon)"[^>]*href=")\/([^"?]+)"/g,
        (_, start: string, file: string) => `${start}/${versioned(file)}"`,
      ),
  };
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    versionedIcons(),
    // pdf.js's character maps, fonts and decoders, at /pdfjs/.
    pdfjsAssets(),
    // The service worker is only for the web build; Tauri serves assets itself.
    !isTauri &&
      VitePWA({
        registerType: 'autoUpdate',
        workbox: {
          // The core's WASM (EPUB and PDF parsing) is over the default 2 MiB.
          maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
          // pdf.js's data files: kept once a PDF has needed them, not all up front.
          runtimeCaching: [
            {
              urlPattern: ({ url }) => url.pathname.startsWith('/pdfjs/'),
              handler: 'CacheFirst',
              options: { cacheName: 'pdfjs' },
            },
          ],
        },
        manifest: {
          name: 'Yuga Reader',
          short_name: 'Yuga Reader',
          description: 'EPUB and PDF library and reader',
          theme_color: '#1c1917',
          background_color: '#fafaf9',
          display: 'standalone',
          // Drawn by icon/generate.mjs, like every other platform's icons.
          icons: [
            { src: versioned('yuga-icon.svg'), sizes: 'any', type: 'image/svg+xml' },
            { src: versioned('yuga-icon-192.png'), sizes: '192x192', type: 'image/png' },
            { src: versioned('yuga-icon-512.png'), sizes: '512x512', type: 'image/png' },
            {
              src: versioned('yuga-icon-maskable-512.png'),
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
      }),
  ],
  define: { __NATIVE__: JSON.stringify(isTauri) },
  worker: { format: 'es' },
  // Both load .wasm relative to their own module URL; pre-bundling would break that.
  optimizeDeps: { exclude: ['@journeyapps/wa-sqlite', '@yuga/core-wasm'] },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    ...(host && { hmr: { protocol: 'ws', host, port: 1421 } }),
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    // Tauri uses Chromium on Windows and WebKit on macOS/iOS/Linux.
    target: process.env.TAURI_ENV_PLATFORM === 'windows' ? 'chrome111' : 'safari16',
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    coverage: { provider: 'v8', reporter: ['text', 'lcov'] },
  },
});
