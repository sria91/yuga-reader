import { invoke } from '@tauri-apps/api/core';
import type { PlatformAdapter, PlatformInfo } from './types.ts';

/** Native implementation: calls Rust commands defined in src-tauri/src/lib.rs. */
export function createTauriAdapter(): PlatformAdapter {
  return {
    info: () => invoke<PlatformInfo>('platform_info'),
  };
}
