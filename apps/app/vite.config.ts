/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

// Set by `tauri ios dev` / `tauri android dev` so devices can reach the dev server.
const host = process.env.TAURI_DEV_HOST;
const isTauri = Boolean(process.env.TAURI_ENV_PLATFORM);

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // The service worker is only for the web build; Tauri serves assets itself.
    !isTauri &&
      VitePWA({
        registerType: 'autoUpdate',
        manifest: {
          name: 'Yuga Reader',
          short_name: 'Yuga',
          description: 'EPUB library and reader',
          theme_color: '#1c1917',
          background_color: '#fafaf9',
          display: 'standalone',
          icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }],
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
