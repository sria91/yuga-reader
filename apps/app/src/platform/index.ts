import type { PlatformAdapter } from './types.ts';

export type { PlatformAdapter, PlatformInfo, PlatformKind } from './types.ts';

/**
 * Chosen at build time (`__NATIVE__`, see vite.config.ts), so a native bundle
 * never contains the web adapter, wa-sqlite or the core WASM, and the web
 * bundle never contains Tauri IPC code.
 */
export async function createPlatformAdapter(): Promise<PlatformAdapter> {
  return __NATIVE__
    ? (await import('./tauri.ts')).createTauriAdapter()
    : (await import('./web/index.ts')).createWebAdapter();
}
