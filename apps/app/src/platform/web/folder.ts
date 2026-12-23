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
} from '../types.ts';
import { MAX_BOOK_BYTES } from '../types.ts';

// Not yet in TypeScript's DOM library.
type PermissionMode = { mode: 'read' };
interface DirectoryHandle {
  kind: 'directory';
  name: string;
  values(): AsyncIterable<DirectoryHandle | FileHandle>;
  getDirectoryHandle(name: string): Promise<DirectoryHandle>;
  getFileHandle(name: string): Promise<FileHandle>;
  queryPermission?(mode: PermissionMode): Promise<PermissionState>;
  requestPermission?(mode: PermissionMode): Promise<PermissionState>;
}
interface FileHandle {
  kind: 'file';
  name: string;
  getFile(): Promise<File>;
}
/** Chromium's FileSystemObserver, not yet in TypeScript's DOM types. */
interface FileSystemObserverLike {
  observe(handle: DirectoryHandle, options: { recursive: boolean }): Promise<void>;
  disconnect(): void;
}
type FileSystemObserverClass = new (callback: () => void) => FileSystemObserverLike;
type DirectoryPicker = (options: { id?: string; mode?: 'read' }) => Promise<DirectoryHandle>;

const isEpubName = (name: string) => name.length > 5 && name.toLowerCase().endsWith('.epub');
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
  let observer: FileSystemObserverLike | null = null;
  /** (Re)starts watching the chosen folder; resolves to whether it is watched. */
  async function observe(): Promise<boolean> {
    observer?.disconnect();
    observer = null;
    const Observer = (globalThis as { FileSystemObserver?: FileSystemObserverClass })
      .FileSystemObserver;
    const handle = await root();
    if (!Observer || !onChange || !handle || !(await permitted(handle))) return false;
    const notify = onChange;
    const next = new Observer(() => notify());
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
    return ((await handle.queryPermission?.({ mode: 'read' })) ?? 'granted') === 'granted';
  }

  async function granted(): Promise<DirectoryHandle> {
    const handle = await root();
    if (!handle) throw new Error('No library folder is chosen');
    if (!(await permitted(handle))) throw new Error('No permission to read the library folder');
    return handle;
  }

  return {
    remembersAccess: true,
    async folder() {
      const handle = await root();
      return handle ? { name: handle.name } : null;
    },
    async pick() {
      let handle: DirectoryHandle;
      try {
        handle = await showDirectoryPicker({ id: 'yuga-library', mode: 'read' });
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
      const ok = ((await handle.requestPermission?.({ mode: 'read' })) ?? 'granted') === 'granted';
      if (ok && onChange && !observer) await observe();
      return ok;
    },
    watch(listener) {
      onChange = listener;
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
            } else if (isEpubName(entry.name)) books.push([path, entry]);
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
  let skipped: SkippedFile[] = [];
  const savedName = () => localStorage.getItem(NAME_KEY);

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
          skipped = [];
          for (const file of picked) {
            const parts = file.webkitRelativePath.split('/').slice(1);
            if (parts.some((p) => p.startsWith('.')) || !isEpubName(parts.at(-1) ?? '')) continue;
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
