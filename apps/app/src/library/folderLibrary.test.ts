import { migrate, migrations } from '@yuga/db';
import { createMemoryDatabase } from '@yuga/db/testing';
import { describe, expect, it } from 'vitest';
import { syncOnce } from '../sync/engine.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { BOOKS, FILES } from '../test/syncDevice.ts';
import { folderStorage } from '../platform/folderStorage.ts';
import {
  copiedFrom,
  copyCovers,
  loadLibrary,
  saveLibrary,
  type DeviceAbout,
  type LoadOptions,
} from './folderLibrary.ts';
import { createLibrary, LAST_SCAN } from './library.ts';
import {
  dumpLibrary,
  NewerLibraryError,
  restoreLibrary,
  type LibrarySnapshot,
} from './snapshot.ts';

type Cloud = ReturnType<typeof memoryCloudFolder>;

/** A device whose library lives in its copy of the cloud folder. */
async function onCloud(cloud: Cloud) {
  const files = cloud.device();
  const platform = await createFakeLibraryPlatform(BOOKS, FILES);
  Object.assign(platform.source, { syncFiles: files });
  return started(platform, files);
}

function started(
  platform: Awaited<ReturnType<typeof createFakeLibraryPlatform>>,
  files: Cloud extends { device(): infer F } ? F : never,
) {
  const library = createLibrary(platform);
  const id = async (text: string) =>
    (
      await platform.db.select<{ id: string }>('SELECT id FROM books WHERE content_hash = ?', [
        `hash:${text}`,
      ])
    )[0]!.id;
  return {
    platform,
    library,
    files,
    id,
    sync: async () => syncOnce(library.sync, folderTransport(files, await library.sync.node())),
    save: () => saveLibrary(platform.db, library.sync, files),
    /** The app starting again: nothing kept but the device id; the library loaded from the folder. */
    async restart(options?: LoadOptions) {
      const next = started({ ...platform, db: createMemoryDatabase() }, files);
      const loaded = await loadLibrary(next.platform.db, next.library.sync, files, options);
      return { ...next, loaded };
    },
  };
}

const tagsOf = async (d: Awaited<ReturnType<typeof onCloud>>, book = 'dune') =>
  (await d.library.getBookDetails(await d.id(book)))!.tags;

/** The library's own tables, for comparing two databases. */
const contents = async (d: { platform: { db: Parameters<typeof dumpLibrary>[0] } }) =>
  (await dumpLibrary(d.platform.db)).tables;

describe('the library in the library folder', () => {
  it('starts again with the same library from its snapshot', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    await a.library.scan();
    await a.library.tagBooks([await a.id('dune')], 'Sci-Fi', true);
    await a.library.saveReadingPosition(await a.id('emma'), {
      cfi: 'epubcfi(/6/4)',
      fraction: 0.5,
    });
    await a.library.collections.create('Favourites', null);
    await a.sync();
    await a.save();
    const device = await a.library.sync.node();
    expect(cloud.cloud.has(`${device}/library.json`)).toBe(true);

    const again = await a.restart();
    expect(again.loaded).toEqual({ found: true, copiedFrom: null, caughtUp: 0 });
    expect(await again.library.sync.node()).toBe(device);
    const [x, y] = [await contents(again), await contents(a)];
    // sync_meta differs only in the cursor, which now has this device's own files too.
    for (const t of Object.keys(y)) if (t !== 'sync_meta') expect(x[t], t).toEqual(y[t]);
    // The search index is rebuilt, and nothing loaded counts as a change to send.
    expect((await again.library.listBooks({ search: 'herbert' })).map((b) => b.title)).toEqual([
      'Dune',
    ]);
    expect(await again.library.sync.hasChanges()).toBe(false);
  });

  it('catches up on changes it sent after the snapshot', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    await a.library.scan();
    await a.sync();
    await a.save();
    await a.library.tagBooks([await a.id('dune')], 'Late', true);
    await a.sync(); // Sent, but the app closed before the snapshot was saved.

    const again = await a.restart();
    expect(again.loaded.caughtUp).toBeGreaterThan(0);
    expect(await tagsOf(again)).toEqual(['Late']);
    expect(await again.library.sync.hasChanges()).toBe(false);
  });

  it('keeps changes not yet sent that the snapshot holds, to send next time', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    await a.library.scan();
    await b.library.scan();
    await a.library.tagBooks([await a.id('dune')], 'Unsent', true);
    await a.save();

    const again = await a.restart();
    expect(await tagsOf(again)).toEqual(['Unsent']);
    expect(await again.library.sync.hasChanges()).toBe(true);
    await again.sync();
    cloud.deliver();
    await b.sync();
    expect(await tagsOf(b)).toEqual(['Unsent']);
  });

  it('takes in other devices’ changes delivered since', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    await a.library.scan();
    await b.library.scan();
    await a.save();
    await b.library.tagBooks([await b.id('dune')], 'From B', true);
    await b.sync();
    cloud.deliver();

    const again = await a.restart();
    expect(await tagsOf(again)).toEqual(['From B']);
  });

  it('rebuilds from the change files alone when there is no snapshot', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    await a.library.scan();
    await a.library.tagBooks([await a.id('dune')], 'Kept', true);
    await a.sync();

    const again = await a.restart();
    expect(again.loaded).toEqual({
      found: false,
      copiedFrom: null,
      caughtUp: expect.any(Number),
    });
    // The books come back with a scan; their changes waited for them.
    expect(await again.library.listBooks()).toEqual([]);
    await again.library.scan();
    expect(await tagsOf(again)).toEqual(['Kept']);
  });

  it('says so when the snapshot can’t be read yet', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    await a.library.scan();
    await a.save();
    const path = `${await a.library.sync.node()}/library.json`;
    a.files.copy.set(path, '{"v":1,"sch'); // Half downloaded.
    await expect(a.restart()).rejects.toThrow('may still be downloading');
  });
});

/** A device that scanned the folder and saved its library, and a new device to open it. */
async function scannedThenNew({ complete = true } = {}) {
  const cloud = memoryCloudFolder();
  const a = await onCloud(cloud);
  const b = await onCloud(cloud);
  await a.library.scan();
  await a.library.tagBooks([await a.id('dune')], 'Sci-Fi', true);
  await a.sync();
  if (!complete)
    await a.platform.db.execute(
      "UPDATE settings SET value_json = json_set(value_json, '$.complete', json('false')) WHERE key = ?",
      [LAST_SCAN],
    );
  await a.save();
  cloud.deliver();
  b.platform.source.reads.length = 0;
  return { cloud, a, b, from: await a.library.sync.node() };
}

const placesOf = (d: { platform: { db: Parameters<typeof dumpLibrary>[0] } }) =>
  d.platform.db.select<{ file_path: string; file_ref: string | null; file_mtime: number | null }>(
    'SELECT file_path, file_ref, file_mtime FROM books ORDER BY file_path',
  );

describe('a new device', () => {
  it('says in its about file whether its last scan saw the whole folder', async () => {
    const { a, from } = await scannedThenNew();
    const about = JSON.parse(await a.files.read(`${from}/about.json`)) as DeviceAbout;
    expect(about.scanned).toEqual({ at: expect.any(String), complete: true });
  });

  it('starts from the library of a device that saw the whole folder', async () => {
    const { a, b, from } = await scannedThenNew();
    const again = await b.restart({ refsArePaths: true });
    expect(again.loaded).toEqual({ found: false, copiedFrom: from, caughtUp: 0 });
    expect(await tagsOf(again)).toEqual(['Sci-Fi']);
    // Its own: this device's id, nothing of the other's to send, and not yet scanned here.
    expect(await again.library.sync.node()).not.toBe(from);
    expect(await again.library.sync.hasChanges()).toBe(false);
    const cursor = JSON.parse((await again.library.sync.cursor())!) as Record<string, number>;
    expect(cursor[from]).toBeGreaterThan(0);
    expect(
      await again.platform.db.select('SELECT 1 FROM settings WHERE key = ?', [LAST_SCAN]),
    ).toEqual([]);
    expect(await copiedFrom(again.platform.db)).toEqual([from]);
    expect((await placesOf(again)).map((p) => [p.file_ref, p.file_mtime])).toEqual(
      (await placesOf(a)).map((p) => [p.file_path, null]),
    );

    // A scan finds its books where they were, without reading them.
    const summary = await again.library.scan();
    expect(summary.added).toBe(0);
    expect(again.platform.source.reads).toEqual([]);
    expect((await placesOf(again)).every((p) => p.file_mtime !== null)).toBe(true);
    expect(await tagsOf(again)).toEqual(['Sci-Fi']);
  });

  it('finds the books by path where refs aren’t paths (Android)', async () => {
    const { b } = await scannedThenNew();
    const again = await b.restart({ refsArePaths: false });
    expect((await placesOf(again)).every((p) => p.file_ref === null)).toBe(true);
    await again.library.scan();
    expect(again.platform.source.reads).toEqual([]);
    expect((await placesOf(again)).map((p) => p.file_ref)).toEqual(['a.epub', 'b.epub', 'c.epub']);
    expect(await tagsOf(again)).toEqual(['Sci-Fi']);
  });

  it('reads a book again whose file changed size since', async () => {
    const { b } = await scannedThenNew();
    const again = await b.restart({ refsArePaths: true });
    again.platform.source.put('a.epub', 'dune, revised');
    await again.library.scan();
    expect(again.platform.source.reads).toEqual(['a.epub']);
  });

  it('doesn’t start from a device whose last scan was partial', async () => {
    const { b } = await scannedThenNew({ complete: false });
    const again = await b.restart({ refsArePaths: true });
    expect(again.loaded.copiedFrom).toBeNull();
    expect(await again.library.listBooks()).toEqual([]);
  });

  it('carries on from the other device’s changes sent after its snapshot', async () => {
    const { cloud, a, b } = await scannedThenNew();
    await a.library.tagBooks([await a.id('emma')], 'Later', true);
    await a.sync();
    cloud.deliver();
    const again = await b.restart({ refsArePaths: true });
    expect(again.loaded.caughtUp).toBeGreaterThan(0);
    expect(await tagsOf(again, 'emma')).toEqual(['Later']);
    expect(await again.library.sync.hasChanges()).toBe(false);
  });

  it('reads covers from the other device’s folder until they are copied over', async () => {
    const { cloud, a, b, from } = await scannedThenNew();
    await a.files.writeBytes(`${from}/covers/x.jpg`, new Uint8Array([7]));
    cloud.deliver();
    const again = await b.restart({ refsArePaths: true });
    const device = { get: async () => again.library.sync.node(), set: async () => {} };
    const storage = folderStorage(
      { ...again.platform.source, syncFiles: b.files },
      device,
      again.platform.db,
    );
    expect(await storage.read('covers/x.jpg')).toEqual(new Uint8Array([7]));

    expect(await copyCovers(again.platform.db, again.library.sync, b.files)).toBe(1);
    const self = await again.library.sync.node();
    expect(await b.files.listCovers(self)).toEqual(['x.jpg']);
    expect(await copiedFrom(again.platform.db)).toEqual([]);
    await b.files.removeDevice(from);
    expect(await storage.read('covers/x.jpg')).toEqual(new Uint8Array([7]));
  });
});

describe('a new device, when things go wrong', () => {
  it('starts empty when the library to copy can’t be restored', async () => {
    const { b, from } = await scannedThenNew();
    const path = `${from}/library.json`;
    const snapshot = JSON.parse(await b.files.read(path)) as LibrarySnapshot;
    snapshot.tables.books!.rows[0]![0] = null; // A book without an id: refused.
    b.files.copy.set(path, JSON.stringify(snapshot));
    const again = await b.restart({ refsArePaths: true });
    expect(again.loaded.copiedFrom).toBeNull();
    expect(await again.library.listBooks()).toEqual([]);
    await again.library.scan();
    expect(await tagsOf(again)).toEqual(['Sci-Fi']);
  });

  it('keeps the devices the copied library took over from', async () => {
    const { cloud, a, b } = await scannedThenNew();
    await a.library.sync.adopt('gone0000000001');
    await a.save();
    cloud.deliver();
    const again = await b.restart({ refsArePaths: true });
    expect(
      await again.platform.db.select("SELECT value FROM sync_meta WHERE key = 'adopted'"),
    ).toEqual([{ value: '["gone0000000001"]' }]);
  });

  it('keeps reading covers from there while some couldn’t be copied', async () => {
    const { cloud, a, b, from } = await scannedThenNew();
    await a.files.writeBytes(`${from}/covers/x.jpg`, new Uint8Array([7]));
    cloud.deliver();
    const again = await b.restart({ refsArePaths: true });
    const files = { ...b.files, readBytes: async () => Promise.reject(new Error('offline')) };
    expect(await copyCovers(again.platform.db, again.library.sync, files)).toBe(0);
    expect(await copiedFrom(again.platform.db)).toEqual([from]);
    expect(await copyCovers(again.platform.db, again.library.sync, b.files)).toBe(1);
    expect(await copiedFrom(again.platform.db)).toEqual([]);
  });
});

describe('a device copying a copy', () => {
  it('reads covers from every device they are still coming from', async () => {
    const { cloud, a, b, from } = await scannedThenNew();
    await a.files.writeBytes(`${from}/covers/x.jpg`, new Uint8Array([7]));
    cloud.deliver();
    // The second device copies the first's library, scans, and saves, its covers not yet copied.
    const second = await b.restart({ refsArePaths: true });
    await second.library.scan();
    await second.save();
    const middle = await second.library.sync.node();

    const c = await onCloud(cloud);
    cloud.deliver();
    const third = await c.restart({ refsArePaths: true });
    expect(third.loaded.copiedFrom).toBe(middle);
    expect(await copiedFrom(third.platform.db)).toEqual([middle, from]);
    const device = { get: async () => third.library.sync.node(), set: async () => {} };
    const storage = folderStorage(
      { ...third.platform.source, syncFiles: c.files },
      device,
      third.platform.db,
    );
    expect(await storage.read('covers/x.jpg')).toEqual(new Uint8Array([7]));
    expect(await copyCovers(third.platform.db, third.library.sync, c.files)).toBe(1);
    expect(await copiedFrom(third.platform.db)).toEqual([]);
  });
});

describe('restoreLibrary', () => {
  it('brings a snapshot from an older schema up to date', async () => {
    const old = createMemoryDatabase();
    const before = migrations.filter((m) => m.version < migrations.at(-1)!.version);
    await migrate(old, before);
    await old.execute(
      `INSERT INTO books (id, content_hash, title, sort_title, file_path, file_size)
       VALUES ('b1', 'hash:old', 'Old Book', 'old book', 'old.epub', 3)`,
    );
    const snapshot: LibrarySnapshot = {
      ...(await dumpLibrary(old)),
      device: 'd1',
      own: 0,
    };
    expect(snapshot.schema).toBe(before.at(-1)!.version);

    const db = createMemoryDatabase();
    await restoreLibrary(db, snapshot);
    expect(await db.select('SELECT title FROM books')).toEqual([{ title: 'Old Book' }]);
    expect(await db.select('SELECT max(version) AS v FROM schema_migrations')).toEqual([
      { v: migrations.at(-1)!.version },
    ]);
  });

  it('refuses a snapshot from a newer Yuga', async () => {
    const db = createMemoryDatabase();
    const snapshot: LibrarySnapshot = { v: 1, schema: 9999, device: 'd1', own: 0, tables: {} };
    await expect(restoreLibrary(db, snapshot)).rejects.toThrow(NewerLibraryError);
  });
});
