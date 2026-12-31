import { describe, expect, it } from 'vitest';
import { syncOnce } from '../sync/engine.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { BOOKS, FILES } from '../test/syncDevice.ts';
import {
  deviceLabel,
  forgetDevice,
  listSyncDevices,
  StillArrivingError,
  tidyThisDevice,
} from './cleanup.ts';
import { saveLibrary } from './folderLibrary.ts';
import { createLibrary } from './library.ts';

const COVER = new Uint8Array([1, 2, 3]);
const WITH_COVER = {
  ...BOOKS,
  dune: { ...BOOKS.dune, cover: { path: 'c.jpg', mediaType: 'image/jpeg' }, coverBytes: COVER },
};

async function onCloud(cloud: ReturnType<typeof memoryCloudFolder>, os = 'macos') {
  const platform = await createFakeLibraryPlatform(WITH_COVER, FILES);
  const files = cloud.device();
  Object.assign(platform.source, { syncFiles: files });
  Object.assign(platform, { info: async () => ({ kind: 'desktop', os, coreVersion: '0' }) });
  const library = createLibrary(platform);
  await library.scan();
  const id = async (text: string) =>
    (
      await platform.db.select<{ id: string }>('SELECT id FROM books WHERE content_hash = ?', [
        `hash:${text}`,
      ])
    )[0]!.id;
  const sync = async () =>
    syncOnce(library.sync, folderTransport(files, await library.sync.node()));
  const save = () => saveLibrary(platform.db, library.sync, files, { os });
  return { platform, library, files, id, sync, save };
}

const tags = async (d: Awaited<ReturnType<typeof onCloud>>) =>
  (await d.library.getBookDetails(await d.id('dune')))!.tags;

describe('cleaning up .yuga-sync', () => {
  it('lists the devices, this one first', async () => {
    const cloud = memoryCloudFolder();
    const mac = await onCloud(cloud, 'macos');
    const phone = await onCloud(cloud, 'android');
    await mac.library.tagBooks([await mac.id('dune')], 'Mine', true);
    await phone.sync();
    await phone.save();
    await mac.sync();
    await mac.save();
    cloud.deliver();
    const devices = await listSyncDevices(mac.platform, mac.library);
    expect(devices.map((d) => [d.self, d.os, deviceLabel(d)])).toEqual([
      [true, 'macos', 'Mac (this device)'],
      [false, 'android', 'Android device'],
    ]);
    expect(devices[0]!.changeFiles).toBe(1);
    expect(devices[0]!.savedAt).toEqual(expect.any(String));
  });

  it('tidies this device’s folder: one change file, no unused covers', async () => {
    const cloud = memoryCloudFolder();
    const mac = await onCloud(cloud);
    const dune = await mac.id('dune');
    for (const tag of ['a', 'b', 'c']) {
      await mac.library.tagBooks([dune], tag, true);
      await mac.sync();
    }
    const device = await mac.library.sync.node();
    // A cover left from an earlier one.
    await mac.files.writeBytes(`${device}/covers/old.jpg`, COVER);
    const kept = (await mac.files.listCovers(device)).filter((n) => n !== 'old.jpg');

    const result = await tidyThisDevice(mac.platform, mac.library);
    expect(result).toEqual({
      booksForgotten: 0,
      changeFiles: { before: 3, after: 1 },
      coversRemoved: 1,
    });
    expect(await mac.files.listCovers(device)).toEqual(kept);

    // Another device still gets everything from the one file.
    const other = await onCloud(cloud);
    cloud.deliver();
    await other.sync();
    expect(await tags(other)).toEqual(['a', 'b', 'c']);
  });

  it('drops books no longer in the folder, which come back whole when found again', async () => {
    const cloud = memoryCloudFolder();
    const mac = await onCloud(cloud);
    const dune = await mac.id('dune');
    await mac.library.tagBooks([dune], 'Spice', true);
    await mac.library.saveReadingPosition(dune, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.4 });
    await mac.library.annotations.addBookmark(dune, {
      cfi: 'epubcfi(/6/4!/4/2/1:0)' as never,
      text: 'Here',
    });
    await mac.sync();
    const [cover] = await mac.platform.db.select<{ cover_path: string }>(
      'SELECT cover_path FROM books WHERE id = ?',
      [dune],
    );
    expect(cover?.cover_path).toBeTruthy();

    mac.platform.source.remove('a.epub');
    await mac.library.scan();
    const result = await tidyThisDevice(mac.platform, mac.library);
    expect(result.booksForgotten).toBe(1);
    expect(await mac.platform.db.select('SELECT id FROM books WHERE id = ?', [dune])).toEqual([]);
    expect(await mac.platform.db.select('SELECT * FROM annotations')).toEqual([]);
    expect(mac.platform.storage.files.has(cover!.cover_path)).toBe(false);
    expect((await mac.library.listBooks({ search: 'herbert' })).map((b) => b.title)).toEqual([]);
    expect(await mac.library.listTags()).toEqual([]);

    // Other devices still get its changes, from the one compacted file.
    const other = await onCloud(cloud);
    cloud.deliver();
    await other.sync();
    expect(await tags(other)).toEqual(['Spice']);

    // Found again: back as it was.
    mac.platform.source.put('a.epub', 'dune');
    await mac.library.scan();
    const back = await mac.id('dune');
    expect((await mac.library.getBookDetails(back))!.tags).toEqual(['Spice']);
    expect((await mac.library.getReadingState(back))?.cfi).toBe('epubcfi(/6/4!/4/2/1:0)');
    expect(await mac.library.annotations.list(back)).toHaveLength(1);
  });

  it('forgets a device without losing its changes', async () => {
    const cloud = memoryCloudFolder();
    const mac = await onCloud(cloud);
    const old = await onCloud(cloud, 'android');
    await old.library.tagBooks([await old.id('dune')], 'From the old phone', true);
    await old.sync();
    await old.save();
    cloud.deliver();
    await mac.sync();
    const oldId = await old.library.sync.node();

    expect(await forgetDevice(mac.platform, mac.library, oldId)).toEqual({
      carried: expect.any(Number),
    });
    expect([...cloud.cloud.keys()].some((p) => p.startsWith(`${oldId}/`))).toBe(false);

    // A new device still gets the old phone's changes, now from this one's files.
    const fresh = await onCloud(cloud);
    cloud.deliver();
    await fresh.sync();
    expect(await tags(fresh)).toEqual(['From the old phone']);

    // And after this device compacts its files, too.
    await mac.library.tagBooks([await mac.id('emma')], 'Mac', true);
    await mac.sync(); // A second file, for tidying to make one of.
    await tidyThisDevice(mac.platform, mac.library);
    const later = await onCloud(cloud);
    cloud.deliver();
    await later.sync();
    expect(await tags(later)).toEqual(['From the old phone']);
  });

  it('won’t forget a device whose changes haven’t all arrived', async () => {
    const cloud = memoryCloudFolder();
    const mac = await onCloud(cloud);
    const old = await onCloud(cloud);
    await old.library.tagBooks([await old.id('dune')], 'One', true);
    await old.sync();
    await old.library.tagBooks([await old.id('dune')], 'Two', true);
    await old.sync();
    // Only the second file has arrived: the first is still on its way.
    cloud.deliver((path) => path.endsWith('00000002-00000002.json'));
    await expect(
      forgetDevice(mac.platform, mac.library, await old.library.sync.node()),
    ).rejects.toThrow(StillArrivingError);
    expect([...cloud.cloud.keys()].length).toBeGreaterThan(0);
  });

  it('won’t forget itself', async () => {
    const mac = await onCloud(memoryCloudFolder());
    await expect(
      forgetDevice(mac.platform, mac.library, await mac.library.sync.node()),
    ).rejects.toThrow('can’t forget itself');
  });
});
