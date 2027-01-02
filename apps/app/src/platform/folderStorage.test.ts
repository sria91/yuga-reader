import { createMemoryDatabase } from '@yuga/db/testing';
import { migrate } from '@yuga/db';
import { describe, expect, it } from 'vitest';
import { createFakePlatform } from '../test/fakePlatform.ts';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { folderStorage } from './folderStorage.ts';
import type { CoverCache } from './types.ts';

/** A cover cache in memory, counting what it is asked. */
function memoryCache() {
  const copies = new Map<string, Uint8Array>();
  const cache: CoverCache & { copies: typeof copies } = {
    copies,
    read: async (path) => copies.get(path)?.slice() ?? null,
    write: async (path, bytes) => void copies.set(path, bytes.slice()),
    remove: async (path) => void copies.delete(path),
  };
  return cache;
}

async function storageWith(cache: CoverCache | null) {
  const platform = await createFakePlatform({});
  const files = memoryCloudFolder().device();
  const reads: string[] = [];
  const counted = { ...files, readBytes: (p: string) => (reads.push(p), files.readBytes(p)) };
  const db = createMemoryDatabase();
  await migrate(db);
  const device = { get: async () => 'dev1', set: async () => {} };
  const storage = folderStorage({ ...platform.source, syncFiles: counted }, device, db, cache);
  return { storage, files, reads };
}

describe('covers kept on the device', () => {
  it('reads a cover from the folder once, then from the cache', async () => {
    const cache = memoryCache();
    const { storage, files, reads } = await storageWith(cache);
    await files.writeBytes('dev1/covers/a.jpg', new Uint8Array([1, 2]));
    expect(await storage.read('covers/a.jpg')).toEqual(new Uint8Array([1, 2]));
    await Promise.resolve();
    expect(await storage.read('covers/a.jpg')).toEqual(new Uint8Array([1, 2]));
    expect(reads).toEqual(['dev1/covers/a.jpg']);
  });

  it('keeps a new cover as written, and forgets a removed one', async () => {
    const cache = memoryCache();
    const { storage, reads } = await storageWith(cache);
    await storage.write('covers/b.jpg', new Uint8Array([3]));
    await storage.write('covers/b.jpg', new Uint8Array([4]));
    expect(await storage.read('covers/b.jpg')).toEqual(new Uint8Array([4]));
    expect(reads).toEqual([]);
    await storage.remove('covers/b.jpg');
    expect(cache.copies.size).toBe(0);
    await expect(storage.read('covers/b.jpg')).rejects.toThrow();
  });

  it('reads from the folder when the cache fails or is emptied', async () => {
    const broken: CoverCache = {
      read: async () => Promise.reject(new Error('disk full')),
      write: async () => Promise.reject(new Error('disk full')),
      remove: async () => Promise.reject(new Error('disk full')),
    };
    const { storage, files } = await storageWith(broken);
    await files.writeBytes('dev1/covers/c.jpg', new Uint8Array([5]));
    expect(await storage.read('covers/c.jpg')).toEqual(new Uint8Array([5]));
    await storage.write('covers/d.jpg', new Uint8Array([6]));
    await storage.remove('covers/d.jpg');
  });
});
