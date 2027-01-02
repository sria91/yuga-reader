import { migrate, type Database } from '@yuga/db';
import { createMemoryDatabase } from '@yuga/db/testing';
import type {
  BookInspection,
  BookMetadata,
  CalibreBook,
  PlatformAdapter,
} from '../platform/types.ts';
import { isValidStoragePath } from '../platform/types.ts';

export const emptyMetadata: BookMetadata = {
  format: 'epub',
  epubVersion: '3.0',
  identifier: null,
  title: null,
  authors: [],
  language: null,
  publisher: null,
  publishedAt: null,
  description: null,
  series: null,
  layout: 'reflowable',
  cover: null,
  spineLen: 1,
};

/** What the fake core's `thumbnail` returns for `image`. */
export const fakeThumbnail = (image: Uint8Array) =>
  new Uint8Array([...new TextEncoder().encode('thumb:'), ...image]);

/**
 * Fake core: a "book" is its UTF-8 bytes. `inspect` looks the text up in
 * `books` (unknown text = not a book); the content hash is the text itself.
 * `thumbnail` decodes anything except images starting with `<` (as SVG would).
 */
export function fakeCore(
  books: Record<string, Partial<BookMetadata> & { coverBytes?: Uint8Array }>,
) {
  const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  return {
    async inspect(bytes: Uint8Array): Promise<BookInspection> {
      const key = decode(bytes);
      const book = books[key];
      if (!book) throw new Error('not a ZIP archive');
      const metadata = { ...book };
      delete metadata.coverBytes;
      return { contentHash: `hash:${key}`, metadata: { ...emptyMetadata, ...metadata } };
    },
    async extractCover(bytes: Uint8Array) {
      return books[decode(bytes)]?.coverBytes ?? null;
    },
    async thumbnail(image: Uint8Array) {
      if (image[0] === '<'.charCodeAt(0)) throw new Error('unrecognised image format');
      return fakeThumbnail(image);
    },
  };
}

export function memoryStorage() {
  const files = new Map<string, Uint8Array>();
  const check = (path: string) => {
    if (!isValidStoragePath(path)) throw new Error(`Invalid storage path \`${path}\``);
  };
  return {
    files,
    async write(path: string, bytes: Uint8Array) {
      check(path);
      files.set(path, bytes.slice());
    },
    async read(path: string) {
      check(path);
      const bytes = files.get(path);
      if (!bytes) throw new Error(`No file ${path}`);
      return bytes.slice();
    },
    async remove(path: string) {
      check(path);
      files.delete(path);
    },
  };
}

/**
 * A library folder in memory. Files are "books" in the fake core's sense
 * (their text); `ref` is the path. Starts with no folder chosen: `pick()`
 * chooses `pickName` (null: the user cancels). `others` are files that aren't
 * books (Calibre's covers): read, never listed.
 */
export function memorySource() {
  const files = new Map<string, { bytes: Uint8Array; modifiedMs: number }>();
  const others = new Map<string, Uint8Array>();
  let clock = 1_000;
  const state = {
    files,
    chosen: null as string | null,
    /** Whether access is granted now (the web can lose it between visits). */
    permission: 'granted' as 'granted' | 'prompt',
    pickName: 'Books' as string | null,
    remembersAccess: true,
    /** As on desktop and the web; false plays Android's document ids. */
    refsArePaths: true,
    /** Paths read, in order: shows what a scan had to open. */
    reads: [] as string[],
    skipped: [] as { path: string; reason: string }[],
    others,
    /** What `calibre` reports: the libraries found and their books. */
    calibreLibrary: { libraries: [] as string[], books: [] as CalibreBook[] },
    calibre: {
      libraries: async () => [...state.calibreLibrary.libraries],
      books: async () => structuredClone(state.calibreLibrary.books),
    },
    put(path: string, text: string) {
      files.set(path, { bytes: new TextEncoder().encode(text), modifiedMs: (clock += 1) });
    },
    /** Takes a file out of the folder. */
    remove(path: string) {
      files.delete(path);
    },
    move(from: string, to: string) {
      const f = files.get(from);
      if (!f) throw new Error(`No file ${from}`);
      files.delete(from);
      files.set(to, f);
    },
    async folder() {
      return state.chosen ? { name: state.chosen } : null;
    },
    async pick() {
      if (state.pickName === null) return null;
      state.chosen = state.pickName;
      state.permission = 'granted';
      return { name: state.chosen };
    },
    async access() {
      return state.chosen ? state.permission : 'none';
    },
    async reconnect() {
      if (!state.chosen) return false;
      state.permission = 'granted';
      return true;
    },
    async list(onProgress?: (found: number) => void) {
      if (!state.chosen || state.permission !== 'granted')
        throw new Error('No access to the folder');
      const listed = [...files].map(([path, f]) => ({
        ref: path,
        path,
        size: f.bytes.byteLength,
        modifiedMs: f.modifiedMs,
      }));
      onProgress?.(listed.length);
      return { files: listed, skipped: [...state.skipped] };
    },
    /** Whether this folder can be watched; `change()` then plays an outside change. */
    watchable: true,
    onChange: null as (() => void) | null,
    async watch(onChange: () => void) {
      state.onChange = onChange;
      return state.watchable;
    },
    change() {
      if (state.watchable) state.onChange?.();
    },
    /** Books deleted from the folder, by ref. */
    deleted: [] as string[],
    /** Set to make `deleteBook` fail, as a folder that can't be changed. */
    deleteError: null as string | null,
    async deleteBook(ref: string) {
      if (state.permission !== 'granted') throw new Error('No access to the folder');
      if (state.deleteError) throw new Error(state.deleteError);
      if (!/\.(epub|pdf)$/i.test(ref))
        throw new Error(`Not a book in the library folder: \`${ref}\``);
      files.delete(ref);
      state.deleted.push(ref);
    },
    async read(ref: string) {
      if (state.permission !== 'granted') throw new Error('No access to the folder');
      const f = files.get(ref)?.bytes ?? others.get(ref);
      if (!f) throw new Error(`No file ${ref}`);
      state.reads.push(ref);
      return f.slice();
    },
  };
  return state;
}

/**
 * A speech engine that speaks until told: `finish()` ends the utterance as
 * spoken; `stop()` (the app's) ends it as stopped.
 */
export function fakeSpeech() {
  let pending: ((finished: boolean) => void) | null = null;
  const end = (finished: boolean) => {
    const p = pending;
    pending = null;
    p?.(finished);
  };
  const state = {
    spoken: [] as { text: string; lang: string | null; rate: number }[],
    stopped: 0,
    get speaking() {
      return pending !== null;
    },
    finish: () => end(true),
    speak(text: string, options: { lang: string | null; rate: number }) {
      end(false);
      state.spoken.push({ text, ...options });
      return new Promise<boolean>((resolve) => (pending = resolve));
    },
    stop() {
      state.stopped++;
      end(false);
    },
  };
  return state;
}

/** A device id store, empty to start with. */
export function memoryDeviceId() {
  let id: string | null = null;
  return {
    get: async () => id,
    set: async (next: string) => {
      id = next;
    },
  };
}

export async function createFakePlatform(books: Parameters<typeof fakeCore>[0] = {}): Promise<
  PlatformAdapter & {
    storage: ReturnType<typeof memoryStorage>;
    source: ReturnType<typeof memorySource>;
    opened: string[];
    /** Look up and Translate requests, as `lookUp: text` / `translate: text`. */
    services: string[];
    speech: ReturnType<typeof fakeSpeech>;
    /** Files handed over by `exportFile`. */
    exported: { name: string; mime: string; text: string }[];
    /** What an older Yuga kept in the app, for `openDatabase` to open; null once dropped. */
    legacy: { db: Database; covers: Map<string, Uint8Array> } | null;
  }
> {
  // Migrated to start with, for screens tested without opening (library/open.ts).
  let inner = createMemoryDatabase();
  await migrate(inner);
  const db: Database = {
    select: (sql, params) => inner.select(sql, params),
    execute: (sql, params) => inner.execute(sql, params),
    batch: (statements) => inner.batch(statements),
  };
  let legacy: { db: Database; covers: Map<string, Uint8Array> } | null = null;
  const opened: string[] = [];
  const services: string[] = [];
  const exported: { name: string; mime: string; text: string }[] = [];
  return {
    info: async () => ({ kind: 'desktop', os: 'testos', coreVersion: '0.0.0-test' }),
    core: fakeCore(books),
    db,
    get legacy() {
      return legacy;
    },
    set legacy(value) {
      legacy = value;
    },
    async openDatabase() {
      inner = legacy?.db ?? createMemoryDatabase();
      return { legacy: !!legacy };
    },
    async dropLegacy() {
      legacy = null;
      inner = createMemoryDatabase();
    },
    async readLegacyCover(path) {
      const bytes = legacy?.covers.get(path);
      if (!bytes) throw new Error(`No file ${path}`);
      return bytes.slice();
    },
    storage: memoryStorage(),
    source: memorySource(),
    device: memoryDeviceId(),
    opened,
    async openExternal(url) {
      opened.push(url);
    },
    services,
    async lookUp(text) {
      services.push(`lookUp: ${text}`);
    },
    async translate(text) {
      services.push(`translate: ${text}`);
    },
    speech: fakeSpeech(),
    exported,
    async exportFile({ name, mime, data }) {
      exported.push({ name, mime, text: new TextDecoder().decode(data) });
      return true;
    },
  };
}

/** A fake platform whose folder "Books" is chosen and holds `files` (path → book text). */
export async function createFakeLibraryPlatform(
  books: Parameters<typeof fakeCore>[0],
  files: Record<string, string>,
) {
  const platform = await createFakePlatform(books);
  await platform.source.pick();
  for (const [path, text] of Object.entries(files)) platform.source.put(path, text);
  return platform;
}

/** A book in a fake Calibre library: `details` over empty ones, keyed by its file. */
export function calibreBook(file: string, details: Partial<CalibreBook> = {}): CalibreBook {
  return {
    key: `uuid:${file}`,
    file,
    cover: null,
    title: null,
    authors: [],
    series: null,
    tags: [],
    description: null,
    publisher: null,
    language: null,
    ...details,
  };
}
