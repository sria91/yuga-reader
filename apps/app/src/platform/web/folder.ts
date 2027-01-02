/**
 * The library folder in a browser. Two ways in:
 *
 * - **File System Access** (Chromium): `showDirectoryPicker`. The handle is
 *   kept in IndexedDB, so the folder survives reloads; the browser may still
 *   ask for permission again on a later visit (`access()` is then `prompt`).
 * - **`<input webkitdirectory>`** (Firefox, Safari): the picked files live in
 *   memory for this visit only. The folder's name is remembered so the app
 *   can ask for it again by name.
 *
 * Only the first can write, so only it syncs: in the folder's `.yuga-sync`,
 * as desktop does (ADR-0012). It asks for read-write access for that.
 *
 * Both follow the listing rules in `LibrarySource`. The browser never exposes
 * symlinks to either, so there are none to skip.
 */
import type {
  FolderAccess,
  FolderListing,
  LibraryFolder,
  LibrarySource,
  SkippedFile,
  SourceFile,
  SyncFiles,
} from '../types.ts';
import { COVERS_DIR, MAX_BOOK_BYTES, syncPath } from '../types.ts';

// Not yet in TypeScript's DOM library.
/** Read-write: the app writes its sync files in the folder (ADR-0012), never the books. */
const READ_WRITE = { mode: 'readwrite' } as const;
type PermissionMode = typeof READ_WRITE;
interface DirectoryHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirectoryHandle | FileHandle>;
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandle>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandle>;
  removeEntry?(name: string, options?: { recursive?: boolean }): Promise<void>;
  queryPermission?(mode: PermissionMode): Promise<PermissionState>;
  requestPermission?(mode: PermissionMode): Promise<PermissionState>;
}
interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<{
    write(data: string | Uint8Array): Promise<void>;
    close(): Promise<void>;
  }>;
}
/** Chromium's FileSystemObserver, not yet in TypeScript's DOM types. */
interface FileSystemObserverLike {
  observe(handle: DirectoryHandle, options: { recursive: boolean }): Promise<void>;
  disconnect(): void;
}
/** What changed, relative to the observed folder; not every Chromium fills it in. */
type ObserverRecord = { relativePathComponents?: readonly string[] };
type FileSystemObserverClass = new (
  callback: (records: readonly ObserverRecord[]) => void,
) => FileSystemObserverLike;
type DirectoryPicker = (options: {
  id?: string;
  mode?: 'read' | 'readwrite';
}) => Promise<DirectoryHandle>;

/** The folder of sync files in the library folder, as on desktop (sync_files.rs). */
const SYNC_DIR = '.yuga-sync';
const MAX_SYNC_FILE_BYTES = 64 * 1024 * 1024;
/** A plain name: letters, digits, `-`, `_` and `.`, not starting with `.`. */
const plainName = (name: string) =>
  name.length > 0 && name.length <= 128 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name);
const syncParts = syncPath;
const isSyncPath = (path: string) => {
  try {
    syncPath(path);
    return true;
  } catch {
    return false;
  }
};
const notFound = (e: unknown) => e instanceof DOMException && e.name === 'NotFoundError';

const isEpubName = (name: string) => name.length > 5 && name.toLowerCase().endsWith('.epub');
/** A book the library reads: an EPUB or a PDF. */
const isBookName = (name: string) =>
  isEpubName(name) || (name.length > 4 && name.toLowerCase().endsWith('.pdf'));
const tooLarge = 'Larger than 512 MiB';
const unpacked = 'An unpacked EPUB folder (as Apple Books keeps them); zip it to read it here';

export function createWebLibrarySource(): LibrarySource {
  const picker = (globalThis as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
  return picker ? handleSource(picker) : inputSource();
}

// --- File System Access ------------------------------------------------------

function handleSource(showDirectoryPicker: DirectoryPicker): LibrarySource {
  const store = handleStore();
  let cached: Promise<DirectoryHandle | null> | undefined;
  const root = () => (cached ??= store.get().catch(() => null));
  /** File handles from the last listing, by ref. */
  let handles = new Map<string, FileHandle>();

  // Chromium can watch a picked folder (FileSystemObserver); other browsers can't.
  let onChange: (() => void) | null = null;
  let onSync: (() => void) | null = null;
  let observer: FileSystemObserverLike | null = null;
  /** (Re)starts watching the chosen folder; resolves to whether it is watched. */
  async function observe(): Promise<boolean> {
    observer?.disconnect();
    observer = null;
    const Observer = (globalThis as { FileSystemObserver?: FileSystemObserverClass })
      .FileSystemObserver;
    const handle = await root();
    if (!Observer || !onChange || !handle || !(await permitted(handle))) return false;
    const books = onChange;
    const sync = onSync;
    const next = new Observer((records) => {
      // Sync files are hidden from scans: a change only among them needs no rescan.
      const inSync = (r: ObserverRecord) => r.relativePathComponents?.[0] === SYNC_DIR;
      if (records.length === 0 || !records.every(inSync)) books();
      if (sync && records.some((r) => inSync(r) || !r.relativePathComponents)) sync();
    });
    try {
      await next.observe(handle, { recursive: true });
    } catch {
      return false;
    }
    observer = next;
    return true;
  }

  // Browsers without the permission methods grant a picked handle for good.
  async function permitted(handle: DirectoryHandle): Promise<boolean> {
    return ((await handle.queryPermission?.(READ_WRITE)) ?? 'granted') === 'granted';
  }

  async function granted(): Promise<DirectoryHandle> {
    const handle = await root();
    if (!handle) throw new Error('No library folder is chosen');
    if (!(await permitted(handle))) throw new Error('No permission to use the library folder');
    return handle;
  }

  /** `.yuga-sync`, or null when there is none yet and `create` is false. */
  async function syncDir(create: boolean): Promise<DirectoryHandle | null> {
    const handle = await granted();
    try {
      return await handle.getDirectoryHandle(SYNC_DIR, { create });
    } catch (e) {
      if (!create && notFound(e)) return null;
      throw e;
    }
  }

  async function syncFile(path: string): Promise<File> {
    const parts = syncParts(path);
    let dir = await syncDir(false);
    if (!dir) throw new Error(`No sync file ${path}`);
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    const file = await (await dir.getFileHandle(parts.at(-1)!)).getFile();
    if (file.size > MAX_SYNC_FILE_BYTES) throw new Error(`Sync file too large: ${path}`);
    return file;
  }

  async function writeSyncFile(path: string, data: string | Uint8Array) {
    const parts = syncParts(path);
    if ((typeof data === 'string' ? data.length : data.byteLength) > MAX_SYNC_FILE_BYTES)
      throw new Error(`Sync file too large: ${path}`);
    let dir = (await syncDir(true))!;
    for (const part of parts.slice(0, -1))
      dir = await dir.getDirectoryHandle(part, { create: true });
    const file = await dir.getFileHandle(parts.at(-1)!, { create: true });
    if (!file.createWritable) throw new Error('This browser cannot write to the folder');
    // Chromium writes to a hidden swap file and moves it into place on close.
    const out = await file.createWritable();
    await out.write(data);
    await out.close();
  }

  const syncFiles: SyncFiles = {
    async list() {
      const base = await syncDir(false);
      if (!base) return [];
      const files: { path: string; size: number }[] = [];
      const walk = async (dir: DirectoryHandle, rel: string) => {
        for await (const entry of dir.values()) {
          if (!plainName(entry.name)) continue; // hidden, such as a write in progress
          const path = rel ? `${rel}/${entry.name}` : entry.name;
          if (entry.kind === 'directory') {
            if (!rel) await walk(entry, path);
          } else if (entry.name.endsWith('.json')) {
            files.push({ path, size: (await entry.getFile()).size });
          }
        }
      };
      await walk(base, '');
      return files;
    },
    read: async (path) => (await syncFile(path)).text(),
    readBytes: async (path) => new Uint8Array(await (await syncFile(path)).arrayBuffer()),
    write: (path, text) => writeSyncFile(path, text),
    writeBytes: (path, bytes) => writeSyncFile(path, bytes),
    async listCovers(device) {
      syncParts(`${device}/library.json`);
      const base = await syncDir(false);
      const names: string[] = [];
      try {
        const dir = await (await base?.getDirectoryHandle(device))?.getDirectoryHandle(COVERS_DIR);
        if (dir)
          for await (const entry of dir.values())
            if (entry.kind === 'file' && isSyncPath(`${device}/${COVERS_DIR}/${entry.name}`))
              names.push(entry.name);
      } catch (e) {
        if (!notFound(e)) throw e;
      }
      return names.sort();
    },
    async removeDevice(device) {
      syncParts(`${device}/library.json`);
      const base = await syncDir(false);
      try {
        await base?.removeEntry?.(device, { recursive: true });
      } catch (e) {
        if (!notFound(e)) throw e;
      }
    },
    async remove(path) {
      const parts = syncParts(path);
      let dir = await syncDir(false);
      if (!dir) return;
      try {
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        await dir.removeEntry?.(parts.at(-1)!);
      } catch (e) {
        if (!notFound(e)) throw e;
      }
    },
  };

  return {
    remembersAccess: true,
    refsArePaths: true,
    syncFiles,
    async folder() {
      const handle = await root();
      return handle ? { name: handle.name } : null;
    },
    async pick() {
      let handle: DirectoryHandle;
      try {
        handle = await showDirectoryPicker({ id: 'yuga-library', ...READ_WRITE });
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return null;
        throw e;
      }
      await store.set(handle);
      cached = Promise.resolve(handle);
      handles = new Map();
      if (onChange) await observe();
      return { name: handle.name };
    },
    async access(): Promise<FolderAccess> {
      const handle = await root();
      if (!handle) return 'none';
      return (await permitted(handle)) ? 'granted' : 'prompt';
    },
    async reconnect() {
      const handle = await root();
      if (!handle) return false;
      const ok = ((await handle.requestPermission?.(READ_WRITE)) ?? 'granted') === 'granted';
      if (ok && onChange && !observer) await observe();
      return ok;
    },
    watch(listener, sync) {
      onChange = listener;
      onSync = sync ?? null;
      return observe().catch(() => false);
    },
    async list(onProgress) {
      const listing: FolderListing = { files: [], skipped: [] };
      const found = new Map<string, FileHandle>();
      const pending: [DirectoryHandle, string][] = [[await granted(), '']];
      while (pending.length) {
        const [dir, rel] = pending.shift()!;
        const books: [string, FileHandle][] = [];
        try {
          for await (const entry of dir.values()) {
            if (entry.name.startsWith('.')) continue;
            const path = rel ? `${rel}/${entry.name}` : entry.name;
            if (entry.kind === 'directory') {
              if (isEpubName(entry.name)) listing.skipped.push({ path, reason: unpacked });
              else pending.push([entry, path]);
            } else if (isBookName(entry.name)) books.push([path, entry]);
          }
          // Sizes and dates, a folder at a time: one by one, a large library lists slowly.
          const files = await Promise.all(books.map(([, handle]) => handle.getFile()));
          books.forEach(([path, handle], i) => {
            addFile(listing, path, files[i]!);
            found.set(path, handle);
          });
          onProgress?.(listing.files.length);
        } catch (e) {
          if (!rel) throw e;
          listing.incomplete = true;
          listing.skipped.push({ path: rel, reason: `Could not open the folder: ${message(e)}` });
        }
      }
      handles = found;
      onProgress?.(listing.files.length);
      return listing;
    },
    async read(ref) {
      const parts = checkedRef(ref);
      // A scan reads what it just listed: skip walking the path again.
      let handle = handles.get(ref);
      if (!handle) {
        let dir = await granted();
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        handle = await dir.getFileHandle(parts.at(-1)!);
      } else await granted();
      return readFile(await handle.getFile());
    },
    async deleteBook(ref) {
      const parts = checkedRef(ref);
      const name = parts.at(-1)!;
      if (parts.some((p) => p.startsWith('.')) || !isBookName(name)) {
        throw new Error(`Not a book in the library folder: \`${ref}\``);
      }
      let dir = await granted();
      try {
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
        // A file, not a folder named like a book.
        await dir.getFileHandle(name);
        if (!dir.removeEntry) throw new Error('This browser can’t delete files in the folder');
        await dir.removeEntry(name);
      } catch (e) {
        if (!notFound(e)) throw e;
      }
      handles.delete(ref);
    },
  };
}

/** The chosen handle, in IndexedDB (handles survive structured cloning, not JSON). */
function handleStore() {
  const open = () =>
    new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('yuga-library-folder', 1);
      req.onupgradeneeded = () => req.result.createObjectStore('handles');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  const run = async <T>(mode: IDBTransactionMode, op: (s: IDBObjectStore) => IDBRequest<T>) => {
    const db = await open();
    try {
      return await new Promise<T>((resolve, reject) => {
        const req = op(db.transaction('handles', mode).objectStore('handles'));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: () =>
      run<DirectoryHandle | undefined>('readonly', (s) => s.get('library')).then((h) => h ?? null),
    set: (handle: DirectoryHandle) => run('readwrite', (s) => s.put(handle, 'library')),
  };
}

// --- <input webkitdirectory> --------------------------------------------------

const NAME_KEY = 'yuga.libraryFolderName';

function inputSource(): LibrarySource {
  let files: Map<string, File> | null = null;
  /** The picked `.yuga-sync` files, by their path in it. */
  let synced = new Map<string, File>();
  let skipped: SkippedFile[] = [];
  const savedName = () => localStorage.getItem(NAME_KEY);

  const cantWrite = async () => {
    throw new Error('This browser can’t save changes to the folder');
  };
  const syncFile = (path: string) => {
    const file = synced.get(syncParts(path).join('/'));
    if (!file) throw new Error(`No sync file ${path}`);
    if (file.size > MAX_SYNC_FILE_BYTES) throw new Error(`Sync file too large: ${path}`);
    return file;
  };
  /** Read from the files as picked: a browser that can't write the folder still opens the library. */
  const syncFiles: SyncFiles = {
    readOnly: true,
    list: async () =>
      [...synced]
        .filter(([path]) => path.split('/').length <= 2 && path.endsWith('.json'))
        .map(([path, file]) => ({ path, size: file.size })),
    read: async (path) => syncFile(path).text(),
    readBytes: async (path) => new Uint8Array(await syncFile(path).arrayBuffer()),
    write: cantWrite,
    writeBytes: cantWrite,
    remove: cantWrite,
    removeDevice: cantWrite,
    listCovers: async (device) =>
      [...synced.keys()]
        .filter((path) => path.startsWith(`${device}/${COVERS_DIR}/`))
        .map((path) => path.split('/')[2]!)
        .sort(),
  };

  function pick(): Promise<LibraryFolder | null> {
    // Created and clicked synchronously: the picker needs the user's click.
    const input = document.createElement('input');
    input.type = 'file';
    input.webkitdirectory = true;
    input.multiple = true;
    input.hidden = true;
    input.dataset.testid = 'library-folder-input';
    document.body.append(input);
    const done = new Promise<LibraryFolder | null>((resolve) => {
      input.addEventListener('cancel', () => resolve(null), { once: true });
      input.addEventListener(
        'change',
        () => {
          const picked = Array.from(input.files ?? []);
          // webkitRelativePath is "<folder>/<path inside it>".
          const name = picked[0]?.webkitRelativePath.split('/')[0] || savedName() || 'Folder';
          files = new Map();
          synced = new Map();
          skipped = [];
          for (const file of picked) {
            const parts = file.webkitRelativePath.split('/').slice(1);
            if (parts[0] === SYNC_DIR && parts.length > 1) {
              const path = parts.slice(1).join('/');
              try {
                syncParts(path);
                synced.set(path, file);
              } catch {
                // Not a sync file: a write in progress, or another app's.
              }
              continue;
            }
            if (parts.some((p) => p.startsWith('.')) || !isBookName(parts.at(-1) ?? '')) continue;
            const path = parts.join('/');
            // A folder named *.epub (an unpacked book) shows up as its files.
            const bundle = parts.slice(0, -1).findIndex(isEpubName);
            if (bundle >= 0) {
              const at = parts.slice(0, bundle + 1).join('/');
              if (!skipped.some((s) => s.path === at)) skipped.push({ path: at, reason: unpacked });
              continue;
            }
            files.set(path, file);
          }
          localStorage.setItem(NAME_KEY, name);
          resolve({ name });
        },
        { once: true },
      );
    });
    input.click();
    return done.finally(() => input.remove());
  }

  return {
    remembersAccess: false,
    refsArePaths: true,
    syncFiles,
    // The picked files are a snapshot: there is nothing to watch.
    watch: async () => false,
    async folder() {
      const name = savedName();
      return name ? { name } : null;
    },
    pick,
    async access() {
      if (files) return 'granted';
      return savedName() ? 'prompt' : 'none';
    },
    reconnect: async () => (await pick()) !== null,
    async list(onProgress) {
      if (!files) throw new Error('Choose the library folder again to read it');
      const listing: FolderListing = { files: [], skipped: [...skipped] };
      for (const [path, file] of files) addFile(listing, path, file);
      onProgress?.(listing.files.length);
      return listing;
    },
    async read(ref) {
      const file = files?.get(checkedRef(ref).join('/'));
      if (!file) throw new Error(`Not a file in the library folder: \`${ref}\``);
      return readFile(file);
    },
  };
}

// --- shared --------------------------------------------------------------------

function addFile(listing: FolderListing, path: string, file: File) {
  if (file.size > MAX_BOOK_BYTES) listing.skipped.push({ path, reason: tooLarge });
  else
    listing.files.push({
      ref: path,
      path,
      size: file.size,
      modifiedMs: file.lastModified,
    } satisfies SourceFile);
}

function checkedRef(ref: string): string[] {
  const parts = ref.split('/');
  if (!ref || parts.some((p) => !p || p === '.' || p === '..' || p.includes('\\'))) {
    throw new Error(`Not a file in the library folder: \`${ref}\``);
  }
  return parts;
}

async function readFile(file: File): Promise<Uint8Array> {
  if (file.size > MAX_BOOK_BYTES) throw new Error(tooLarge);
  return new Uint8Array(await file.arrayBuffer());
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
