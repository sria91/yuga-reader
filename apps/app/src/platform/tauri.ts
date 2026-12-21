import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { Database, Row, SqlValue, Statement } from '@yuga/db';
import type {
  BookInspection,
  BookStorage,
  CoreApi,
  PlatformAdapter,
  PlatformInfo,
} from './types.ts';

/**
 * Native implementation: calls the Rust commands in src-tauri/src. Binary
 * payloads go as raw IPC bodies, not JSON arrays.
 */
export function createTauriAdapter(): PlatformAdapter {
  const core: CoreApi = {
    inspect: (bytes) => invoke<BookInspection>('core_inspect', bytes),
    async extractCover(bytes) {
      const cover = new Uint8Array(await invoke<ArrayBuffer>('core_extract_cover', bytes));
      return cover.byteLength > 0 ? cover : null;
    },
    async thumbnail(image) {
      return new Uint8Array(await invoke<ArrayBuffer>('core_thumbnail', image));
    },
  };

  const db: Database = {
    select: <T extends Row>(sql: string, params: SqlValue[] = []) =>
      invoke<T[]>('db_select', { sql, params }),
    execute: (sql, params = []) => invoke<number>('db_execute', { sql, params }),
    batch: (statements: Statement[]) => invoke<void>('db_batch', { statements }),
  };

  const storage: BookStorage = {
    write: (path, bytes) => invoke<void>('storage_write', bytes, { headers: { 'x-path': path } }),
    read: async (path) => new Uint8Array(await invoke<ArrayBuffer>('storage_read', { path })),
    remove: (path) => invoke<void>('storage_remove', { path }),
  };

  return {
    info: () => invoke<PlatformInfo>('platform_info'),
    core,
    db,
    storage,
    // Scoped to http(s) and mailto in src-tauri/capabilities/default.json.
    openExternal: (url) => openUrl(url),
  };
}
