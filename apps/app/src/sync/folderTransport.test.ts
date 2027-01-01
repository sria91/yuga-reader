import { describe, expect, it } from 'vitest';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { device } from '../test/syncDevice.ts';
import { folderTransport } from './folderTransport.ts';

/** A device syncing through its copy of the cloud folder. */
async function onCloud(cloud: ReturnType<typeof memoryCloudFolder>, compactAt?: number) {
  const files = cloud.device();
  const d = await device(null, undefined, {
    transport: async (library) => folderTransport(files, await library.sync.node(), { compactAt }),
  });
  return { ...d, files };
}

const tags = async (d: Awaited<ReturnType<typeof onCloud>>, book = 'dune') =>
  (await d.library.getBookDetails(await d.id(book)))!.tags;

describe('sync through the library folder', () => {
  it('uses a listing given to it once, then lists afresh', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    await a.library.tagBooks([await a.id('dune')], 'Sci-Fi', true);
    const files = cloud.device();
    await a.sync();
    cloud.deliver();
    const listed = await files.list();
    let lists = 0;
    const list = files.list.bind(files);
    files.list = () => {
      lists++;
      return list();
    };
    const transport = folderTransport(files, 'reader', { listed });
    expect((await transport.pull(null)).ops.length).toBeGreaterThan(0);
    expect(lists).toBe(0);
    await transport.pull(null);
    expect(lists).toBe(1);
  });

  it('carries changes between devices as the cloud service delivers them', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    await a.library.tagBooks([await a.id('dune')], 'Sci-Fi', true);
    await a.sync();
    // Each device writes only in its own folder.
    expect([...cloud.cloud.keys()]).toEqual([
      `${await a.library.sync.node()}/00000001-00000001.json`,
    ]);
    await b.sync();
    expect(await tags(b)).toEqual([]); // Not delivered yet.
    cloud.deliver();
    await b.sync();
    expect(await tags(b)).toEqual(['Sci-Fi']);

    await b.library.tagBooks([await b.id('dune')], 'Classic', true);
    await b.sync();
    cloud.deliver();
    await a.sync();
    expect(await tags(a)).toEqual(['Classic', 'Sci-Fi']);
  });

  it('waits for a file that arrives after the one following it', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    const dune = await a.id('dune');
    await a.library.tagBooks([dune], 'One', true);
    await a.sync();
    await a.library.tagBooks([dune], 'One', false);
    await a.library.tagBooks([dune], 'Two', true);
    await a.sync();
    // The second file arrives first: reading it alone would leave B missing the first.
    cloud.deliver((path) => path.endsWith('00000002-00000002.json'));
    await b.sync();
    expect(await tags(b)).toEqual([]);
    cloud.deliver();
    await b.sync();
    expect(await tags(b)).toEqual(['Two']);
  });

  it('compacts a device’s files into one, which a new device reads whole', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud, 3);
    const b = await onCloud(cloud, 3);
    const dune = await a.id('dune');
    for (const tag of ['t1', 't2', 't3', 't4', 't5']) {
      await a.library.tagBooks([dune], tag, true);
      await a.sync();
      if (tag === 't2') {
        cloud.deliver();
        await b.sync(); // B is part way through A's files when they are compacted.
      }
    }
    const node = await a.library.sync.node();
    expect([...cloud.cloud.keys()].sort()).toEqual([
      `${node}/00000001-00000005.json`,
      `${node}/00000006-00000006.json`,
    ]);
    cloud.deliver();
    await b.sync();
    expect(await tags(b)).toEqual(['t1', 't2', 't3', 't4', 't5']);

    const c = await onCloud(cloud, 3);
    cloud.deliver();
    await c.sync();
    expect(await tags(c)).toEqual(['t1', 't2', 't3', 't4', 't5']);
  });

  it('reads a device again from the start when its folder starts over', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    for (const tag of ['x', 'y']) {
      await a.library.tagBooks([await a.id('emma')], tag, true);
      await a.sync();
    }
    cloud.deliver();
    await b.sync();
    // Someone deletes .yuga-sync; A writes its changes again from 1.
    for (const path of [...cloud.cloud.keys()]) cloud.cloud.delete(path);
    cloud.deliver();
    a.files.copy.clear();
    await a.library.tagBooks([await a.id('emma')], 'z', true);
    await a.sync();
    cloud.deliver();
    await b.sync();
    expect(await tags(b, 'emma')).toEqual(['x', 'y', 'z']);
  });

  it('skips a file it can’t read yet, and reads it next time', async () => {
    const cloud = memoryCloudFolder();
    const a = await onCloud(cloud);
    const b = await onCloud(cloud);
    await a.library.tagBooks([await a.id('dune')], 'Later', true);
    await a.sync();
    cloud.deliver();
    const [path] = [...b.files.copy.keys()];
    const whole = b.files.copy.get(path!)!;
    b.files.copy.set(path!, whole.slice(0, 10)); // Half downloaded.
    await b.sync();
    expect(await tags(b)).toEqual([]);
    b.files.copy.set(path!, whole);
    await b.sync();
    expect(await tags(b)).toEqual(['Later']);
  });
});
