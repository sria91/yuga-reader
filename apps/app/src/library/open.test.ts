import { describe, expect, it } from 'vitest';
import { createFakeLibraryPlatform, createFakePlatform } from '../test/fakePlatform.ts';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { BOOKS, FILES } from '../test/syncDevice.ts';
import { createLibrary } from './library.ts';
import { coversCopied, openLibrary } from './open.ts';

const COVER = new Uint8Array([1, 2, 3]);
const BOOKS_WITH_COVERS = {
  ...BOOKS,
  dune: { ...BOOKS.dune, cover: { path: 'c.jpg', mediaType: 'image/jpeg' }, coverBytes: COVER },
};

/** A device whose library an older Yuga kept in the app: its database and covers. */
async function withOldLibrary(cloud = memoryCloudFolder()) {
  const old = await createFakeLibraryPlatform(BOOKS_WITH_COVERS, FILES);
  const oldLibrary = createLibrary(old);
  await oldLibrary.scan();
  await oldLibrary.tagBooks(
    (await old.db.select<{ id: string }>('SELECT id FROM books')).map((r) => r.id),
    'Mine',
    true,
  );

  const platform = await createFakeLibraryPlatform(BOOKS_WITH_COVERS, FILES);
  const files = cloud.device();
  Object.assign(platform.source, { syncFiles: files });
  platform.legacy = { db: old.db, covers: old.storage.files };
  return { platform, files, cloud, coverCount: old.storage.files.size };
}

const titles = async (platform: Awaited<ReturnType<typeof createFakePlatform>>) =>
  (await createLibrary(platform).listBooks()).map((b) => b.title).sort();

describe('openLibrary', () => {
  it('moves a library kept in the app into the folder, then deletes it', async () => {
    const { platform, cloud, coverCount } = await withOldLibrary();
    expect(coverCount).toBeGreaterThan(0);
    const progress: unknown[] = [];
    expect(await openLibrary(platform, (p) => progress.push(p))).toEqual({
      status: 'ready',
      readOnly: false,
    });
    expect(platform.legacy).toBeNull();
    expect(progress).toContainEqual({ step: 'moving', done: coverCount, total: coverCount });
    // Opened again from the folder alone: the same library.
    expect(await titles(platform)).toEqual(['Dune', 'Emma', 'The Hobbit']);
    const device = await createLibrary(platform).sync.node();
    expect(cloud.cloud.has(`${device}/library.json`)).toBe(true);
    expect([...platform.storage.files.keys()]).toHaveLength(coverCount);
    const [dune] = await createLibrary(platform).listBooks({ search: 'dune' });
    expect((await createLibrary(platform).getBookDetails(dune!.id))!.tags).toEqual(['Mine']);

    // And every start after.
    await openLibrary(platform);
    expect(await titles(platform)).toEqual(['Dune', 'Emma', 'The Hobbit']);
  });

  it('keeps the old library when moving it fails, and tries again next time', async () => {
    const { platform, files } = await withOldLibrary();
    const write = files.write;
    files.write = async (path, text) => {
      if (path.endsWith('/library.json')) throw new Error('Drive full');
      return write(path, text);
    };
    await expect(openLibrary(platform)).rejects.toThrow('Drive full');
    expect(platform.legacy).not.toBeNull();

    files.write = write;
    expect(await openLibrary(platform)).toEqual({ status: 'ready', readOnly: false });
    expect(platform.legacy).toBeNull();
    expect(await titles(platform)).toEqual(['Dune', 'Emma', 'The Hobbit']);
  });

  it('opens an empty library before a folder is chosen', async () => {
    const platform = await createFakePlatform(BOOKS);
    expect(await openLibrary(platform)).toEqual({ status: 'ready', readOnly: false });
    expect(await titles(platform)).toEqual([]);
  });

  it('asks for the folder again where access must be granted again', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, FILES);
    Object.assign(platform.source, { syncFiles: memoryCloudFolder().device() });
    platform.source.permission = 'prompt';
    expect(await openLibrary(platform)).toEqual({ status: 'needs-access' });
  });

  it('opens read-only from a folder this platform can’t write', async () => {
    const cloud = memoryCloudFolder();
    const writer = await createFakeLibraryPlatform(BOOKS, FILES);
    const writerFiles = cloud.device();
    Object.assign(writer.source, { syncFiles: writerFiles });
    await openLibrary(writer);
    await createLibrary(writer).scan();
    const { saveLibrary } = await import('./folderLibrary.ts');
    await saveLibrary(writer.db, createLibrary(writer).sync, writerFiles);
    // The same device in a browser that can only read the folder.
    const reader = await createFakeLibraryPlatform(BOOKS, FILES);
    reader.device = writer.device;
    cloud.deliver();
    const readOnly = { ...cloud.device(), readOnly: true };
    cloud.deliver();
    Object.assign(reader.source, { syncFiles: readOnly });
    expect(await openLibrary(reader)).toEqual({ status: 'ready', readOnly: true });
    expect(await titles(reader)).toEqual(['Dune', 'Emma', 'The Hobbit']);
  });

  it('starts a new device from a library that saw the whole folder, and copies its covers', async () => {
    const cloud = memoryCloudFolder();
    const first = await createFakeLibraryPlatform(BOOKS, FILES);
    const firstFiles = cloud.device();
    Object.assign(first.source, { syncFiles: firstFiles });
    await openLibrary(first);
    const firstLibrary = createLibrary(first);
    await firstLibrary.scan();
    const from = await firstLibrary.sync.node();
    await firstFiles.writeBytes(`${from}/covers/x.jpg`, COVER);
    const { saveLibrary } = await import('./folderLibrary.ts');
    await saveLibrary(first.db, firstLibrary.sync, firstFiles);

    const next = await createFakeLibraryPlatform(BOOKS, FILES);
    const nextFiles = cloud.device();
    cloud.deliver();
    Object.assign(next.source, { syncFiles: nextFiles });
    expect(await openLibrary(next)).toEqual({ status: 'ready', readOnly: false });
    expect(await titles(next)).toEqual(['Dune', 'Emma', 'The Hobbit']);
    await coversCopied();
    const self = await createLibrary(next).sync.node();
    expect(self).not.toBe(from);
    expect(await nextFiles.listCovers(self)).toEqual(['x.jpg']);
  });

  it('says a copied library must be scanned where refs aren’t paths (Android)', async () => {
    const cloud = memoryCloudFolder();
    const first = await createFakeLibraryPlatform(BOOKS, FILES);
    const firstFiles = cloud.device();
    Object.assign(first.source, { syncFiles: firstFiles });
    await openLibrary(first);
    const firstLibrary = createLibrary(first);
    await firstLibrary.scan();
    const { saveLibrary } = await import('./folderLibrary.ts');
    await saveLibrary(first.db, firstLibrary.sync, firstFiles);

    const next = await createFakeLibraryPlatform(BOOKS, FILES);
    next.source.refsArePaths = false;
    const nextFiles = cloud.device();
    cloud.deliver();
    Object.assign(next.source, { syncFiles: nextFiles });
    expect(await openLibrary(next)).toEqual({ status: 'ready', readOnly: false, unplaced: true });
    const nextLibrary = createLibrary(next);
    await nextLibrary.scan();
    await saveLibrary(next.db, nextLibrary.sync, nextFiles);
    expect(await openLibrary(next)).toEqual({ status: 'ready', readOnly: false });
  });
});
