import { migrate } from '@yuga/db';
import { createMemoryDatabase } from '@yuga/db/testing';
import type { BookInspection, BookMetadata, PlatformAdapter } from '../platform/types.ts';
import { isValidStoragePath } from '../platform/types.ts';

export const emptyMetadata: BookMetadata = {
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
 * `books` (unknown text = not an EPUB); the content hash is the text itself.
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

/** An inbox the test fills with `deliver`, as the OS would. */
export function memoryInbox() {
  const entries = new Map<string, Uint8Array>();
  const listeners = new Set<() => void>();
  return {
    entries,
    deliver(name: string, text: string) {
      entries.set(name, new TextEncoder().encode(text));
      for (const l of listeners) l();
    },
    async list() {
      return [...entries.keys()].sort();
    },
    async read(name: string) {
      const bytes = entries.get(name);
      if (!bytes) throw new Error(`No inbox entry ${name}`);
      return bytes.slice();
    },
    async remove(name: string) {
      entries.delete(name);
    },
    subscribe(onArrival: () => void) {
      listeners.add(onArrival);
      return () => void listeners.delete(onArrival);
    },
  };
}

export async function createFakePlatform(books: Parameters<typeof fakeCore>[0] = {}): Promise<
  PlatformAdapter & {
    storage: ReturnType<typeof memoryStorage>;
    inbox: ReturnType<typeof memoryInbox>;
    opened: string[];
  }
> {
  const db = createMemoryDatabase();
  await migrate(db);
  const opened: string[] = [];
  return {
    info: async () => ({ kind: 'desktop', os: 'testos', coreVersion: '0.0.0-test' }),
    core: fakeCore(books),
    db,
    storage: memoryStorage(),
    inbox: memoryInbox(),
    opened,
    async openExternal(url) {
      opened.push(url);
    },
  };
}

export function fakeFile(name: string, text: string) {
  return new File([text], name, { type: 'application/epub+zip' });
}
