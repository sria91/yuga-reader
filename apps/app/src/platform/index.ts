import { isTauri } from '@tauri-apps/api/core';
import { createTauriAdapter } from './tauri.ts';
import { createWebAdapter } from './web.ts';
import type { PlatformAdapter } from './types.ts';

export type { PlatformAdapter, PlatformInfo, PlatformKind } from './types.ts';

export function createPlatformAdapter(): PlatformAdapter {
  return isTauri() ? createTauriAdapter() : createWebAdapter();
}
