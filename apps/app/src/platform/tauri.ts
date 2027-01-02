import { exit, onBackButtonPress } from '@tauri-apps/api/app';
import { Channel, convertFileSrc, invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import type { Database, Row, SqlValue, Statement } from '@yuga/db';
import type {
  BookInspection,
  DeviceIdStore,
  CalibreBook,
  CoreApi,
  CoverCache,
  FolderAccess,
  FolderListing,
  LibraryFolder,
  LibrarySource,
  PlatformAdapter,
  PlatformInfo,
  SpeechEngine,
} from './types.ts';
import { folderStorage } from './folderStorage.ts';
import { onlineLookUpUrl, onlineTranslateUrl } from './textServices.ts';
import { webSpeechEngine } from './webSpeech.ts';

/** Whether the system took the text (tauri-plugin-text-services). */
const textService = (command: 'look_up' | 'translate', text: string) =>
  invoke<boolean>(`plugin:text-services|${command}`, { text });

function base64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const androidSpeech: SpeechEngine = {
  speak: (text, { lang, rate }) =>
    invoke<boolean>('plugin:text-services|speak', { text, lang, rate }),
  stop: () => void invoke('plugin:text-services|stop_speaking').catch(() => {}),
};

/** `library_inspect`'s result: JSON, so the cover's bytes come as numbers. */
interface NativeInspection extends BookInspection {
  cover: { bytes: number[]; thumbnail: boolean } | null;
}

/**
 * Native implementation: calls the Rust commands in src-tauri/src. Binary
 * payloads go as raw IPC bodies, not JSON arrays, except on Android, whose
 * webview can't give the app a request body: there they cross as JSON, which
 * is why a scan's books never cross at all (`library_inspect`) and a book
 * opened to read comes by URL (`read`).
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

  // tauri-plugin-library-folder (crates/): the native side owns the folder choice.
  const call = <T>(command: string, args?: Record<string, unknown>) =>
    invoke<T>(`plugin:library-folder|${command}`, args);
  const source: LibrarySource = {
    remembersAccess: true,
    // Relative paths on desktop and iOS; document ids on Android.
    refsArePaths: !/Android/i.test(navigator.userAgent),
    folder: () => call<LibraryFolder | null>('folder'),
    pick: () => call<LibraryFolder | null>('pick'),
    access: () => call<FolderAccess>('access'),
    // Natively, access is only lost by revoking it (Android settings) or a moved
    // iOS bookmark: choosing the folder again restores it.
    reconnect: async () => (await call<LibraryFolder | null>('pick')) !== null,
    list(onProgress) {
      const progress = new Channel<number>();
      if (onProgress) progress.onmessage = onProgress;
      return call<FolderListing>('list', { progress });
    },
    // A GET of the app's yuga-book scheme (src-tauri/src/book_protocol.rs):
    // Android's webview gives command results as JSON, a number a byte, but
    // a URL's response as it is.
    async read(ref) {
      const response = await fetch(convertFileSrc(ref, 'yuga-book'));
      if (!response.ok) throw new Error(await response.text());
      return new Uint8Array(await response.arrayBuffer());
    },
    deleteBook: (ref) => call<void>('delete_book', { fileRef: ref }),
    // The book stays in Rust: only its details and cover come across.
    async inspect(ref) {
      const { cover, ...inspection } = await invoke<NativeInspection>('library_inspect', {
        fileRef: ref,
      });
      return {
        ...inspection,
        cover: cover && { bytes: new Uint8Array(cover.bytes), thumbnail: cover.thumbnail },
      };
    },
    cancelInspections: () => invoke<void>('library_cancel_scan_reads'),
    watch(onChange, onSync) {
      const changed = new Channel<'books' | 'sync'>();
      changed.onmessage = (what) => (what === 'sync' ? onSync?.() : onChange());
      return call<boolean>('watch', { changed });
    },
    // Every platform: desktop in Rust, iOS and Android in the plugin's native code.
    syncFiles: {
      list: () => call<{ path: string; size: number }[]>('sync_list'),
      read: (path: string) => call<string>('sync_read', { path }),
      write: (path: string, text: string) => call<void>('sync_write', { path, text }),
      readBytes: async (path: string) =>
        new Uint8Array(await call<ArrayBuffer>('sync_read_bytes', { path })),
      writeBytes: (path: string, bytes: Uint8Array) =>
        invoke<void>('plugin:library-folder|sync_write_bytes', bytes, {
          headers: { 'x-path': path },
        }),
      remove: (path: string) => call<void>('sync_remove', { path }),
      listCovers: (device: string) => call<string[]>('sync_list_covers', { device }),
      removeDevice: (device: string) => call<void>('sync_remove_device', { device }),
    },
    // Empty lists on iOS and Android, where the plugin doesn't look for Calibre.
    calibre: {
      libraries: () => call<string[]>('calibre_libraries'),
      books: () => call<CalibreBook[]>('calibre_books'),
    },
  };

  const device: DeviceIdStore = {
    get: () => invoke<string | null>('device_get'),
    set: (id) => invoke<void>('device_set', { id }),
  };
  // In the system's cache folder (cover_cache.rs); an empty answer is no copy.
  const coverCache: CoverCache = {
    read: async (path) => {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>('cover_cache_read', { path }));
      return bytes.byteLength ? bytes : null;
    },
    write: (path, bytes) => invoke<void>('cover_cache_write', bytes, { headers: { path } }),
    remove: (path) => invoke<void>('cover_cache_remove', { path }),
  };
  const android = /Android/i.test(navigator.userAgent);
  return {
    info: () => invoke<PlatformInfo>('platform_info'),
    core,
    db,
    openDatabase: () => invoke<{ legacy: boolean }>('db_open'),
    dropLegacy: () => invoke<void>('db_drop_legacy'),
    readLegacyCover: async (path) =>
      new Uint8Array(await invoke<ArrayBuffer>('storage_read', { path })),
    storage: folderStorage(source, device, db, coverCache),
    source,
    device,
    // Scoped to http(s) and mailto in src-tauri/capabilities/default.json.
    openExternal: (url) => openUrl(url),
    // The system's own where there is one; else online, in the browser.
    lookUp: async (text) => {
      if (!(await textService('look_up', text))) await openUrl(onlineLookUpUrl(text));
    },
    translate: async (text) => {
      if (!(await textService('translate', text))) await openUrl(onlineTranslateUrl(text));
    },
    // Android's webview has no Web Speech API: its speech engine, natively.
    speech: android ? androidSpeech : webSpeechEngine(),
    ...(android && {
      backButton: {
        listen(onBack: () => void) {
          const listener = onBackButtonPress(() => onBack());
          return () => void listener.then((l) => l.unregister());
        },
        // Allowed in src-tauri/capabilities/default.json (core:app:allow-exit).
        exit: () => exit(0),
      },
    }),
    // tauri-plugin-export: base64 crosses the same way everywhere, Android too.
    exportFile: ({ name, mime, data }) =>
      invoke<boolean>('plugin:export|save', { name, mime, data: base64(data) }),
  };
}
