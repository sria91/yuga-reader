import { migrate, migrations } from '@yuga/db';
import { createMemoryDatabase } from '@yuga/db/testing';
import { describe, expect, it } from 'vitest';
import { createLibrary } from '../library/library.ts';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { memorySyncServer } from '../test/memorySyncServer.ts';
import { BOOKS, device, FILES } from '../test/syncDevice.ts';
import { syncOnce } from './engine.ts';

const CFI = (n: number) => `epubcfi(/6/${n}!/4/2)`;

describe('sync between devices', () => {
  it('sends nothing for books a scan found', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    expect(await a.library.sync.capture()).toBe(0);
    expect(await a.sync()).toEqual({ sent: 0, received: 0 });
  });

  it('carries edits, tags and archiving to the other device, and search finds them', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    const dune = await a.id('dune');
    const details = (await a.library.getBookDetails(dune))!;
    await a.library.updateBook(dune, {
      ...details,
      title: 'Dune (1965)',
      authors: ['Frank Herbert', 'Brian Herbert'],
      tags: ['Sci-Fi'],
      series: null,
    });
    await a.library.archiveBooks([await a.id('emma')], true);
    await a.sync();
    await b.sync();

    expect(await b.library.getBookDetails(await b.id('dune'))).toMatchObject({
      title: 'Dune (1965)',
      authors: ['Frank Herbert', 'Brian Herbert'],
      tags: ['Sci-Fi'],
      series: null,
    });
    expect((await b.library.listBooks({ search: 'brian' })).map((x) => x.title)).toEqual([
      'Dune (1965)',
    ]);
    expect((await b.library.listBooks({ status: 'archived' })).map((x) => x.title)).toEqual([
      'Emma',
    ]);
    // What came from A isn't sent back as B's own.
    expect(await b.library.sync.capture()).toBe(0);
    expect(await b.library.sync.pending()).toEqual([]);
  });

  it('keeps the later of two edits to a field, and both edits to different fields', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    const edit = async (d: typeof a, change: object) => {
      const bookId = await d.id('emma');
      await d.library.updateBook(bookId, {
        ...(await d.library.getBookDetails(bookId))!,
        ...change,
      });
    };
    await edit(a, { title: 'Emma (A)' });
    await a.sync();
    await b.sync();
    // B has seen A's change, so its own comes after it whatever the clocks say.
    await edit(b, { title: 'Emma (B)' });
    await edit(a, { tags: ['Classic'] });
    await b.sync();
    await a.sync();
    await b.sync();
    for (const d of [a, b])
      expect(await d.library.getBookDetails(await d.id('emma'))).toMatchObject({
        title: 'Emma (B)',
        tags: ['Classic'],
      });
  });

  it('carries highlights, notes and deletions both ways', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    const h = await a.library.annotations.addHighlight(await a.id('dune'), {
      cfi: CFI(4),
      text: 'Fear is the mind-killer.',
      style: 'yellow',
    });
    await a.sync();
    await b.sync();
    const [onB] = await b.library.annotations.list(await b.id('dune'));
    expect(onB).toMatchObject({ id: h.id, text: 'Fear is the mind-killer.', style: 'yellow' });

    await b.library.annotations.update(h.id, { note: 'Litany', style: 'blue' });
    await b.sync();
    await a.sync();
    expect(await a.library.annotations.get(h.id)).toMatchObject({ note: 'Litany', style: 'blue' });

    await a.library.annotations.remove(h.id);
    await a.sync();
    await b.sync();
    expect(await b.library.annotations.list(await b.id('dune'))).toEqual([]);
  });

  it('merges offline changes made on both devices', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    server.setOffline(true);
    await expect(a.sync()).rejects.toThrow('offline');
    await a.library.annotations.addBookmark(await a.id('hobbit'), {
      cfi: CFI(2),
      text: 'In a hole',
    });
    await b.library.annotations.addBookmark(await b.id('hobbit'), { cfi: CFI(8), text: 'Riddles' });
    await b.library.tagBooks([await b.id('hobbit')], 'Fantasy', true);
    await expect(b.sync()).rejects.toThrow('offline');
    server.setOffline(false);
    await a.sync();
    await b.sync();
    await a.sync();
    for (const d of [a, b]) {
      const marks = await d.library.annotations.list(await d.id('hobbit'));
      expect(marks.map((m) => m.text)).toEqual(['In a hole', 'Riddles']);
      expect((await d.library.getBookDetails(await d.id('hobbit')))!.tags).toEqual(['Fantasy']);
    }
  });

  it('keeps changes for a book until this device has it', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server, { 'a.epub': 'dune' });
    const emma = await a.id('emma');
    await a.library.annotations.addBookmark(emma, { cfi: CFI(6), text: 'Chapter 1' });
    await a.library.saveReadingPosition(emma, { cfi: CFI(10), fraction: 0.4 });
    const shelf = await a.library.collections.create('Favourites', null);
    await a.library.collections.setMembership(shelf.id, [emma, await a.id('dune')], true);
    await a.sync();
    await b.sync();
    expect((await b.library.listBooks({ collection: shelf.id })).map((x) => x.title)).toEqual([
      'Dune',
    ]);

    // The book turns up in B's folder later.
    b.platform.source.put('Austen/emma.epub', 'emma');
    await b.library.scan();
    const there = await b.id('emma');
    expect((await b.library.annotations.list(there)).map((m) => m.text)).toEqual(['Chapter 1']);
    expect(await b.library.getReadingState(there)).toMatchObject({ cfi: CFI(10), progressPct: 40 });
    expect(
      (await b.library.listBooks({ collection: shelf.id, sort: 'title' })).map((x) => x.title),
    ).toEqual(['Dune', 'Emma']);
    expect(await b.library.sync.capture()).toBe(0);
  });

  it('checks for thousands of waiting books in a query or two, not one each', async () => {
    const b = await device(null, { 'a.epub': 'dune' });
    const hlc = (n: number) => `0000000${String(n).padStart(2, '0')}.0000.zz`;
    // Changes for books this device doesn't have, as after forgetting them.
    await b.library.sync.apply(
      Array.from({ length: 2000 }, (_, i) => ({
        entity: 'book' as const,
        key: i === 7 ? 'hash:emma' : `hash:gone-${i}`,
        field: 'title',
        hlc: hlc(10),
        value: `Gone ${i}`,
      })),
    );
    expect(await b.platform.db.select('SELECT count(*) AS n FROM sync_waiting')).toEqual([
      { n: 2000 },
    ]);
    let queries = 0;
    const select = b.platform.db.select.bind(b.platform.db);
    b.platform.db.select = ((...args: Parameters<typeof select>) => {
      queries++;
      return select(...args);
    }) as typeof select;
    // A change that places nothing new still looks for them all.
    await b.library.sync.apply([
      { entity: 'book', key: 'hash:dune', field: 'title', hlc: hlc(11), value: 'Dune!' },
    ]);
    // The device, its clock, the field, and the waiting changes that can be placed: not 2,000.
    expect(queries).toBeLessThanOrEqual(6);
    expect((await b.library.getBookDetails(await b.id('dune')))!.title).toBe('Dune!');

    // One of them turns up: it is placed, and the rest wait still.
    b.platform.source.put('b.epub', 'emma');
    await b.library.scan();
    expect((await b.library.getBookDetails(await b.id('emma')))!.title).toBe('Gone 7');
    expect(await b.platform.db.select('SELECT count(*) AS n FROM sync_waiting')).toEqual([
      { n: 1999 },
    ]);
  });

  it('syncs collections, and deleting one', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    const smart = await a.library.collections.create('Austen', {
      match: 'all',
      conditions: [{ field: 'author', contains: 'Austen' }],
    });
    const manual = await a.library.collections.create('To read', null);
    await a.library.collections.setMembership(manual.id, [await a.id('hobbit')], true);
    await a.sync();
    await b.sync();
    expect(await b.library.collections.list()).toEqual([smart, manual]);
    expect((await b.library.listBooks({ collection: smart.id })).map((x) => x.title)).toEqual([
      'Emma',
    ]);

    await b.library.collections.update(manual.id, 'Next up', null);
    await b.library.collections.setMembership(manual.id, [await b.id('dune')], true);
    await b.sync();
    await a.sync();
    expect(
      (await a.library.listBooks({ collection: manual.id, sort: 'title' })).map((x) => x.title),
    ).toEqual(['Dune', 'The Hobbit']);
    expect((await a.library.collections.get(manual.id))!.name).toBe('Next up');

    await a.library.collections.remove(manual.id);
    await a.sync();
    await b.sync();
    expect(await b.library.collections.list()).toEqual([smart]);
  });

  it('follows the latest position, and keeps the furthest point reached', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    await a.library.saveReadingPosition(await a.id('dune'), { cfi: CFI(80), fraction: 0.8 });
    await a.sync();
    await b.sync();
    // B goes back to an earlier chapter.
    await b.library.saveReadingPosition(await b.id('dune'), { cfi: CFI(20), fraction: 0.2 });
    await b.sync();
    await a.sync();
    const furthest = async (d: typeof a) =>
      (
        await d.platform.db.select(
          'SELECT cfi, progress_pct, furthest_cfi, furthest_pct FROM reading_state WHERE book_id = ?',
          [await d.id('dune')],
        )
      )[0];
    for (const d of [a, b])
      expect(await furthest(d)).toEqual({
        cfi: CFI(20),
        progress_pct: 20,
        furthest_cfi: CFI(80),
        furthest_pct: 80,
      });

    // Marking it unread starts over everywhere.
    await b.library.markBooks([await b.id('dune')], 'unread');
    await b.sync();
    await a.sync();
    expect(await furthest(a)).toEqual({
      cfi: null,
      progress_pct: 0,
      furthest_cfi: null,
      furthest_pct: 0,
    });
    expect(await a.library.getReadingState(await a.id('dune'))).toMatchObject({ status: 'unread' });
  });

  it('syncs reader settings and reading time, but not the library view', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    const settings = await a.library.saveReaderSettings({
      ...(await a.library.getReaderSettings()),
      theme: 'sepia',
      fontScale: 120,
    });
    await a.library.saveLibraryView({
      sort: 'title',
      status: 'all',
      collection: null,
      layout: 'grid',
      format: null,
    });
    const dune = await a.id('dune');
    await a.library.stats.record({
      id: 'session-1',
      bookId: dune,
      day: '2026-12-24',
      startedAt: '2026-12-24T10:00:00.000Z',
      endedAt: '2026-12-24T10:30:00.000Z',
      activeS: 1500,
      startPct: 10,
      endPct: 30,
    });
    await a.sync();
    await b.sync();
    expect(await b.library.getReaderSettings()).toEqual(settings);
    expect((await b.library.getLibraryView()).sort).toBe('added');
    expect(await b.library.stats.book(await b.id('dune'))).toMatchObject({
      seconds: 1500,
      sessions: 1,
    });
    const [state] = await b.platform.db.select(
      'SELECT time_read_s FROM reading_state WHERE book_id = ?',
      [await b.id('dune')],
    );
    expect(state).toEqual({ time_read_s: 1500 });
  });

  it('sends a field changed while it was being sent again later', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const store = a.library.sync;
    await a.library.tagBooks([await a.id('dune')], 'One', true);
    await store.capture();
    const sent = await store.pending();
    await a.library.tagBooks([await a.id('dune')], 'Two', true);
    await store.capture();
    await store.acknowledge(sent);
    expect((await store.pending()).map((op) => op.value)).toEqual([['One', 'Two']]);
  });

  it('applies ops again, or out of order, without changing anything', async () => {
    const server = memorySyncServer();
    const a = await device(server);
    const b = await device(server);
    await a.library.tagBooks([await a.id('dune')], 'First', true);
    await a.library.tagBooks([await a.id('dune')], 'First', false);
    await a.library.tagBooks([await a.id('dune')], 'Second', true);
    await a.sync();
    await b.library.sync.apply([...server.log].reverse());
    await b.library.sync.apply(server.log);
    expect((await b.library.getBookDetails(await b.id('dune')))!.tags).toEqual(['Second']);
    expect(await b.library.sync.apply(server.log)).toBe(0);
  });

  it('ignores malformed and unknown ops', async () => {
    const server = memorySyncServer();
    const b = await device(server);
    const changed = await b.library.sync.apply([
      { entity: 'book', key: 'hash:dune', field: 'title', hlc: 'not a time', value: 'X' },
      { entity: 'gadget' as 'book', key: 'k', field: 'f', hlc: '00000000a.0000.z', value: 1 },
      { entity: 'reading', key: 'hash:dune', field: 'position', hlc: '00000000a.0000.z', value: 7 },
      { entity: 'annotation', key: 'x', field: 'type', hlc: '00000000a.0000.z', value: 'scribble' },
    ]);
    expect(changed).toBe(3);
    expect((await b.library.getBookDetails(await b.id('dune')))!.title).toBe('Dune');
    expect(await b.library.getReadingState(await b.id('dune'))).toMatchObject({ progressPct: 0 });
  });
});

describe('a library from before sync', () => {
  it('sends what it already holds on the first sync', async () => {
    const server = memorySyncServer();
    // A library made with the schema from before sync.
    const db = createMemoryDatabase();
    await migrate(
      db,
      migrations.filter((m) => m.version < 5),
    );
    const platform = { ...(await createFakeLibraryPlatform(BOOKS, FILES)), db };
    const id = 'old-emma';
    await db.batch([
      {
        sql: `INSERT INTO books (id, content_hash, title, sort_title, file_path, file_size)
              VALUES (?, 'hash:emma', 'Emma', 'emma', 'b.epub', 4)`,
        params: [id],
      },
      { sql: 'INSERT INTO reading_state (book_id) VALUES (?)', params: [id] },
    ]);
    await db.execute(
      `INSERT INTO annotations (id, book_id, type, cfi_range, text) VALUES ('n1', ?, 'bookmark', ?, 'Old')`,
      [id, CFI(4)],
    );
    await db.execute(
      `UPDATE reading_state SET cfi = ?, progress_pct = 55, status = 'reading',
         last_opened_at = '2026-01-02T00:00:00.000Z' WHERE book_id = ?`,
      [CFI(55), id],
    );

    await migrate(db);
    await syncOnce(createLibrary(platform).sync, server.transport());
    const b = await device(server);
    await b.sync();
    expect((await b.library.annotations.list(await b.id('emma'))).map((x) => x.text)).toEqual([
      'Old',
    ]);
    expect(await b.library.getReadingState(await b.id('emma'))).toMatchObject({ progressPct: 55 });
    // Books nobody changed send nothing of their details.
    expect(server.log.filter((op) => op.entity === 'book')).toEqual([]);
  });
});
