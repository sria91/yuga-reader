import type { PlatformAdapter } from './types.ts';

/** Browser/PWA implementation. Will use yuga-core-wasm, wa-sqlite and OPFS. */
export function createWebAdapter(): PlatformAdapter {
  return {
    async info() {
      return { kind: 'web', os: 'web', coreVersion: 'wasm (not loaded yet)' };
    },
  };
}
