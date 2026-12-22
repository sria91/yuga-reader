import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { Database, Row, SqlValue, Statement } from '@yuga/db';
import type {
  BookInspection,
  BookStorage,
  CoreApi,
  Inbox,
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

  const inbox: Inbox = {
    list: () => invoke<string[]>('inbox_list'),
    read: async (name) => new Uint8Array(await invoke<ArrayBuffer>('inbox_read', { name })),
    remove: (name) => invoke<void>('inbox_remove', { name }),
    subscribe(onArrival) {
      // macOS/iOS: Rust emits after RunEvent::Opened. Android: MainActivity.kt
      // dispatches a DOM event once a shared book is copied in.
      const unlisten = listen('inbox-changed', () => onArrival());
      window.addEventListener('yuga:inbox', onArrival);
      return () => {
        void unlisten.then((stop) => stop());
        window.removeEventListener('yuga:inbox', onArrival);
      };
    },
  };

  return {
    info: () => invoke<PlatformInfo>('platform_info'),
    core,
    db,
    storage,
    inbox,
    // Scoped to http(s) and mailto in src-tauri/capabilities/default.json.
    openExternal: (url) => openUrl(url),
  };
}
