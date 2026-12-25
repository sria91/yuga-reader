/**
 * Several devices make random changes, sync at random and go offline, then
 * all sync: every device must end with the same library (DEVELOPMENT_PLAN
 * §6.5, the Phase 4 exit check).
 */
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { memorySyncServer } from '../test/memorySyncServer.ts';
import { device } from '../test/syncDevice.ts';
import { folderTransport } from './folderTransport.ts';

const BOOK = fc.constantFrom('dune', 'emma', 'hobbit');
const action = fc.oneof(
  fc.record({ kind: fc.constant('title' as const), book: BOOK, title: fc.constantFrom('X', 'Y') }),
  fc.record({
    kind: fc.constant('tag' as const),
    book: BOOK,
    tag: fc.constantFrom('fun', 'Fun', 'work'),
    add: fc.boolean(),
  }),
  fc.record({
    kind: fc.constant('authors' as const),
    book: BOOK,
    authors: fc.subarray(['Ann', 'Bo', 'Cy']),
  }),
  fc.record({ kind: fc.constant('archive' as const), book: BOOK, on: fc.boolean() }),
  fc.record({ kind: fc.constant('remove' as const), book: BOOK, on: fc.boolean() }),
  fc.record({ kind: fc.constant('read' as const), book: BOOK, at: fc.nat(100) }),
  fc.record({
    kind: fc.constant('mark' as const),
    book: BOOK,
    status: fc.constantFrom('unread' as const, 'finished' as const),
  }),
  fc.record({ kind: fc.constant('highlight' as const), book: BOOK, at: fc.nat(9) }),
  fc.record({
    kind: fc.constant('note' as const),
    pick: fc.nat(),
    note: fc.constantFrom('a', 'b'),
  }),
  fc.record({ kind: fc.constant('unhighlight' as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant('collection' as const), name: fc.constantFrom('P', 'Q') }),
  fc.record({
    kind: fc.constant('rename' as const),
    pick: fc.nat(),
    name: fc.constantFrom('R', 'S'),
  }),
  fc.record({ kind: fc.constant('uncollect' as const), pick: fc.nat() }),
  fc.record({ kind: fc.constant('member' as const), pick: fc.nat(), book: BOOK, on: fc.boolean() }),
  fc.record({ kind: fc.constant('theme' as const), theme: fc.constantFrom('dark', 'sepia') }),
  fc.record({
    kind: fc.constant('session' as const),
    book: BOOK,
    seconds: fc.integer({ min: 1, max: 900 }),
  }),
  fc.record({ kind: fc.constant('sync' as const) }),
  fc.record({ kind: fc.constant('offline' as const), on: fc.boolean() }),
  fc.record({ kind: fc.constant('arrive' as const) }),
);
/** SIM_RUNS for more runs; SIM_SEED to replay a failure's seed. */
const RUNS = {
  numRuns: Number(process.env.SIM_RUNS ?? 40),
  ...(process.env.SIM_SEED ? { seed: Number(process.env.SIM_SEED) } : {}),
  // SIM_NOSHRINK: report the first failure as found; shrinking a long run is slow.
  ...(process.env.SIM_NOSHRINK ? { endOnFailure: true } : {}),
};

type Action = typeof action extends fc.Arbitrary<infer T> ? T : never;

/** Through a cloud folder: syncs and deliveries often enough to cross each other. */
const cloudAction: fc.Arbitrary<Action> = fc.oneof(
  { arbitrary: action, weight: 3 },
  { arbitrary: fc.constant({ kind: 'sync' as const }), weight: 3 },
  { arbitrary: fc.record({ kind: fc.constant('offline' as const), on: fc.boolean() }), weight: 2 },
);

type Device = Awaited<ReturnType<typeof device>>;

/** Everything that syncs, keyed the same on every device. */
async function snapshot({ platform: { db } }: Device) {
  const q = (sql: string) => db.select(sql);
  return {
    books: await q(
      `SELECT b.content_hash, b.title, b.sort_title, b.archived_at, b.deleted_at,
         (SELECT group_concat(a.name, ',') FROM (SELECT a.name FROM book_authors ba
            JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id ORDER BY ba.position) a)
           AS authors,
         (SELECT group_concat(t, ',') FROM (SELECT lower(t.name) AS t FROM book_tags bt
            JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = b.id ORDER BY 1)) AS tags,
         rs.cfi, rs.progress_pct, rs.status, rs.finished_at, rs.furthest_cfi, rs.furthest_pct,
         rs.time_read_s,
         (SELECT title FROM books_fts WHERE book_id = b.id) AS search_title
       FROM books b JOIN reading_state rs ON rs.book_id = b.id ORDER BY b.content_hash`,
    ),
    annotations: await q(
      `SELECT a.id, b.content_hash, a.type, a.cfi_range, a.text, a.note, a.colour, a.created_at,
         a.deleted_at FROM annotations a JOIN books b ON b.id = a.book_id ORDER BY a.id`,
    ),
    collections: await q(
      'SELECT id, name, is_smart, rule_json, created_at, deleted_at FROM collections ORDER BY id',
    ),
    members: await q(
      `SELECT cb.collection_id, b.content_hash FROM collection_books cb
       JOIN books b ON b.id = cb.book_id ORDER BY 1, 2`,
    ),
    settings: (await q("SELECT value_json FROM settings WHERE key = 'reader'")).map((r) =>
      JSON.parse(r.value_json as string),
    ),
    sessions: await q(
      `SELECT s.id, b.content_hash, s.active_s FROM reading_sessions s
       JOIN books b ON b.id = s.book_id ORDER BY s.id`,
    ),
    synced: await q('SELECT entity, key, field, hlc, value_json FROM sync_fields ORDER BY 1, 2, 3'),
  };
}

/** The book the last device started without turns up in its folder. */
async function arrive(d: Device) {
  d.platform.source.put('Later/hobbit.epub', 'hobbit');
  await d.library.scan();
}

async function run(d: Device, a: Action, server: ReturnType<typeof memorySyncServer>, n: number) {
  const { library } = d;
  const [here] = await d.platform.db.select<{ id: string }>(
    'SELECT id FROM books WHERE content_hash = ?',
    ['book' in a ? `hash:${a.book}` : ''],
  );
  // A book this device doesn't have can't be changed here.
  if ('book' in a && !here) return;
  const book = here?.id ?? '';
  const pick = <T>(items: T[], i: number) => (items.length ? items[i % items.length] : undefined);
  const annotations = async () =>
    (
      await Promise.all(
        (await d.platform.db.select<{ id: string }>('SELECT id FROM books')).map((b) =>
          library.annotations.list(b.id),
        ),
      )
    ).flat();
  switch (a.kind) {
    case 'title': {
      const details = await library.getBookDetails(book);
      if (details) await library.updateBook(book, { ...details, title: a.title });
      return;
    }
    case 'authors': {
      const details = await library.getBookDetails(book);
      if (details) await library.updateBook(book, { ...details, authors: a.authors });
      return;
    }
    case 'tag':
      return void (await library.tagBooks([book], a.tag, a.add));
    case 'archive':
      return library.archiveBooks([book], a.on);
    case 'remove':
      return library.removeBooks([book], a.on);
    case 'read':
      return library.saveReadingPosition(book, {
        cfi: `epubcfi(/6/${a.at}!)`,
        fraction: a.at / 100,
      });
    case 'mark':
      return library.markBooks([book], a.status);
    case 'highlight':
      return void (await library.annotations.addHighlight(book, {
        cfi: `epubcfi(/6/${a.at}!)`,
        text: `text ${a.at}`,
        style: 'yellow',
      }));
    case 'note': {
      const h = pick(await annotations(), a.pick);
      if (h) await library.annotations.update(h.id, { note: a.note });
      return;
    }
    case 'unhighlight': {
      const h = pick(await annotations(), a.pick);
      if (h) await library.annotations.remove(h.id);
      return;
    }
    case 'collection':
      return void (await library.collections.create(a.name, null));
    case 'rename': {
      const c = pick(await library.collections.list(), a.pick);
      if (c) await library.collections.update(c.id, a.name, null);
      return;
    }
    case 'uncollect': {
      const c = pick(await library.collections.list(), a.pick);
      if (c) await library.collections.remove(c.id);
      return;
    }
    case 'member': {
      const c = pick(await library.collections.list(), a.pick);
      if (c) await library.collections.setMembership(c.id, [book], a.on);
      return;
    }
    case 'theme':
      return void (await library.saveReaderSettings({
        ...(await library.getReaderSettings()),
        theme: a.theme,
      }));
    case 'session':
      return library.stats.record({
        id: `s-${n}-${await library.sync.node()}`,
        bookId: book,
        day: '2026-12-25',
        startedAt: '2026-12-25T09:00:00.000Z',
        endedAt: '2026-12-25T09:15:00.000Z',
        activeS: a.seconds,
        startPct: 0,
        endPct: 5,
      });
    case 'sync':
      return void (await d.sync().catch(() => undefined));
    case 'offline':
      return server.setOffline(a.on);
    case 'arrive':
      return arrive(d);
  }
}

describe('sync simulation', () => {
  it('brings every device to the same library, whatever each did offline', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.nat(2), action), { minLength: 10, maxLength: 60, size: 'max' }),
        async (steps) => {
          const server = memorySyncServer(5);
          const devices = [
            await device(server),
            await device(server, undefined, { scrambled: true }),
            // One device starts without a book, which may turn up later.
            await device(server, { 'a.epub': 'dune', 'b.epub': 'emma' }, { scrambled: true }),
          ];
          for (const [n, [i, a]] of steps.entries()) {
            // Edits the library refuses (a removed book, a smart collection) are fine.
            await run(devices[i]!, a, server, n).catch((e: Error) => {
              if (!/Error$/.test(e.name) || e.name === 'TypeError') throw e;
            });
          }
          server.setOffline(false);
          await arrive(devices[2]!);
          for (let round = 0; round < 2; round++) for (const d of devices) await d.sync();

          const [first, ...rest] = await Promise.all(devices.map(snapshot));
          for (const other of rest) expect(other).toEqual(first);
          for (const d of devices) expect(await d.library.sync.pending()).toEqual([]);
        },
      ),
      RUNS,
    );
  }, 900_000);

  it('does the same through a cloud folder that delivers files late and out of order', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.tuple(fc.nat(2), cloudAction), { minLength: 20, maxLength: 80, size: 'max' }),
        fc.nat(),
        async (steps, seed) => {
          const cloud = memoryCloudFolder();
          const server = memorySyncServer();
          const onCloud = (compactAt: number, files?: Record<string, string>) => {
            const copy = cloud.device();
            return device(null, files, {
              transport: async (library) =>
                folderTransport(copy, await library.sync.node(), { compactAt }),
            });
          };
          const devices = [
            // Compacting often, so readers meet it part way through.
            await onCloud(2),
            // Never compacting, so a file read out of turn would be lost.
            await onCloud(1000),
            await onCloud(1000, { 'a.epub': 'dune', 'b.epub': 'emma' }),
          ];
          let hash = seed;
          for (const [n, [i, a]] of steps.entries()) {
            if (a.kind === 'offline') {
              // The cloud service delivers some files now, the rest later (or all at the end).
              cloud.deliver((path) => {
                for (const c of `${path}${n}`) hash = Math.imul(hash ^ c.charCodeAt(0), 2654435761);
                hash = (hash ^ (hash >>> 15)) >>> 0;
                return hash % (a.on ? 2 : 4) === 0;
              });
              continue;
            }
            await run(devices[i]!, a, server, n).catch((e: Error) => {
              if (!/Error$/.test(e.name) || e.name === 'TypeError') throw e;
            });
          }
          await arrive(devices[2]!);
          for (let round = 0; round < 2; round++)
            for (const d of devices) {
              await d.sync();
              cloud.deliver();
            }
          for (const d of devices) await d.sync();

          const [first, ...rest] = await Promise.all(devices.map(snapshot));
          for (const other of rest) expect(other).toEqual(first);
        },
      ),
      RUNS,
    );
  }, 900_000);
});
