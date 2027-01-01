/**
 * The device's side of sync (ADR-0012), over the library database.
 *
 * - `capture` turns what the reader changed (marked by the 0005 triggers in
 *   `sync_dirty`) into field values stamped with this device's clock.
 * - `pending` and `acknowledge` are what to send, and what the server has.
 * - `apply` merges what other devices changed and writes the winners into
 *   the library, with the triggers off, so they are not sent back as new.
 *
 * Books are matched across devices by content hash. Changes to a book this
 * device doesn't have wait in `sync_fields` (listed in `sync_waiting`) and
 * are written when a scan adds it (`placeWaiting`).
 */
import type { Database, SqlValue, Statement } from '@yuga/db';
import { formatHlc, newNode, parseHlc, receive, tick, type Hlc } from './hlc.ts';
import { asFurthest, canonical, fieldId, wins, type Versioned } from './merge.ts';
import { muted } from './mute.ts';
import type { Entity, Json, SyncOp } from './protocol.ts';

/** A change to a book's details, as the library writes one. */
export interface BookDetailChange {
  title?: string;
  description?: string;
  publisher?: string;
  authors?: string[];
  series?: { name: string; index: number | null } | null;
  tags?: string[];
}

/** What the store needs from the library to write a book's details. */
export interface SyncHooks {
  /** Statements that give the book these details and refresh its search row. */
  bookDetails(bookId: string, change: BookDetailChange, language: string | null): Statement[];
  /** Statements to run once after any book's details changed. */
  afterBookDetails: Statement[];
  /** This device's sync id (`deviceId`); without it, one is kept in `sync_meta`. */
  device?: () => Promise<string>;
}

/** Settings that follow the reader to other devices. Others belong to the device. */
export const SYNCED_SETTINGS: readonly string[] = ['reader'];

/** Ops sent or applied in one go. */
export const SYNC_PAGE = 2000;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** The order entities are written in, so a collection exists before its books join it. */
const ENTITY_ORDER: Entity[] = [
  'book',
  'collection',
  'reading',
  'annotation',
  'member',
  'setting',
  'session',
];

type Fields = Record<string, Json>;
interface Found {
  key: string;
  values: Fields;
}

const str = (v: Json | undefined): string | null => (typeof v === 'string' ? v : null);
const num = (v: Json | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const pct = (v: Json | undefined): number => Math.min(Math.max(num(v) ?? 0, 0), 100);
const obj = (v: Json | undefined): Record<string, Json> =>
  v && typeof v === 'object' && !Array.isArray(v) ? v : {};
const strings = (v: Json | undefined): string[] | null =>
  Array.isArray(v) && v.every((s) => typeof s === 'string') ? (v as string[]) : null;

/** `<first> <rest>`: a member's or setting's key. */
/**
 * The waiting changes that may be placed now: those of a book, or for one,
 * only once a book with its content hash is here, which `place` needs (as
 * `bookOf`) before anything else; a collection's member also once the
 * collection is. Checked in one query, not by `place` one by
 * one: a device that forgot thousands of books keeps them all waiting, and
 * over a phone's bridge to the database one query each takes many seconds.
 */
const WAITING_FOR_A_BOOK_HERE = `CASE w.entity
  WHEN 'book' THEN EXISTS (SELECT 1 FROM books b WHERE b.content_hash = w.key)
  WHEN 'reading' THEN EXISTS (SELECT 1 FROM books b WHERE b.content_hash = w.key)
  WHEN 'member' THEN EXISTS (SELECT 1 FROM books b
    WHERE b.content_hash = substr(w.key, instr(w.key, ' ') + 1))
    AND EXISTS (SELECT 1 FROM collections c WHERE c.id = substr(w.key, 1, instr(w.key, ' ') - 1))
  WHEN 'annotation' THEN EXISTS (SELECT 1 FROM sync_fields f
    JOIN books b ON b.content_hash = json_extract(f.value_json, '$')
    WHERE f.entity = 'annotation' AND f.key = w.key AND f.field = 'book')
  WHEN 'session' THEN EXISTS (SELECT 1 FROM sync_fields f
    JOIN books b ON b.content_hash = json_extract(f.value_json, '$.book')
    WHERE f.entity = 'session' AND f.key = w.key AND f.field = 'session')
  ELSE 1 END`;

function splitKey(key: string): [string, string] {
  const i = key.indexOf(' ');
  return i < 0 ? [key, ''] : [key.slice(0, i), key.slice(i + 1)];
}

function parseJson(text: string | null): Json {
  if (text === null) return null;
  try {
    return JSON.parse(text) as Json;
  } catch {
    return null;
  }
}

function upsertField(
  entity: string,
  key: string,
  field: string,
  hlc: string,
  value: Json,
  pending: 0 | 1,
): Statement {
  return {
    sql: `INSERT INTO sync_fields (entity, key, field, hlc, value_json, pending)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT (entity, key, field) DO UPDATE SET
            hlc = excluded.hlc, value_json = excluded.value_json, pending = excluded.pending`,
    params: [entity, key, field, hlc, canonical(value), pending],
  };
}

export function createSyncStore(db: Database, hooks: SyncHooks) {
  async function meta(key: string): Promise<string | null> {
    const [row] = await db.select<{ value: string }>('SELECT value FROM sync_meta WHERE key = ?', [
      key,
    ]);
    return row?.value ?? null;
  }

  const putMeta = (key: string, value: string): Statement => ({
    sql: `INSERT INTO sync_meta (key, value) VALUES (?, ?)
          ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    params: [key, value],
  });

  /** This device's id, made on first use. */
  async function node(): Promise<string> {
    if (hooks.device) return hooks.device();
    const known = await meta('node');
    if (known) return known;
    await db.execute('INSERT OR IGNORE INTO sync_meta (key, value) VALUES (?, ?)', [
      'node',
      newNode(),
    ]);
    return (await meta('node'))!;
  }

  async function adopted(): Promise<string[]> {
    try {
      const list: unknown = JSON.parse((await meta('adopted')) ?? '[]');
      return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string') : [];
    } catch {
      return [];
    }
  }

  /** The values the devices set that still stand: the node of their HLC time (formatHlc). */
  async function standing(devices: string[]): Promise<SyncOp[]> {
    if (!devices.length) return [];
    const rows = await db.select<{
      entity: Entity;
      key: string;
      field: string;
      hlc: string;
      value_json: string;
    }>(
      `SELECT entity, key, field, hlc, value_json FROM sync_fields
       WHERE substr(hlc, 16) IN (SELECT value FROM json_each(?)) ORDER BY hlc`,
      [JSON.stringify(devices)],
    );
    return rows.map((r) => ({
      entity: r.entity,
      key: r.key,
      field: r.field,
      hlc: r.hlc,
      value: parseJson(r.value_json),
    }));
  }

  async function clock(): Promise<Hlc | null> {
    const text = await meta('clock');
    return text ? parseHlc(text) : null;
  }

  const bookOf = async (hash: string) =>
    (
      await db.select<{ id: string; language: string | null }>(
        'SELECT id, language FROM books WHERE content_hash = ?',
        [hash],
      )
    )[0] ?? null;

  // What a local row says, as synced fields under its synced key.
  const readers: Record<Entity, (localKey: string) => Promise<Found | null>> = {
    async book(id) {
      const [b] = await db.select<{
        content_hash: string;
        title: string;
        description: string | null;
        publisher: string | null;
        archived_at: string | null;
        deleted_at: string | null;
      }>(
        `SELECT content_hash, title, description, publisher, archived_at, deleted_at
         FROM books WHERE id = ?`,
        [id],
      );
      if (!b) return null;
      const [authors, series, tags] = await Promise.all([
        db.select<{ name: string }>(
          `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
           WHERE ba.book_id = ? AND ba.role = 'aut' ORDER BY ba.position`,
          [id],
        ),
        db.select<{ name: string; idx: number | null }>(
          `SELECT s.name, bs.idx FROM book_series bs JOIN series s ON s.id = bs.series_id
           WHERE bs.book_id = ? LIMIT 1`,
          [id],
        ),
        db.select<{ name: string }>(
          'SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?',
          [id],
        ),
      ]);
      return {
        key: b.content_hash,
        values: {
          title: b.title,
          description: b.description,
          publisher: b.publisher,
          authors: authors.map((a) => a.name),
          series: series[0] ? { name: series[0].name, index: series[0].idx } : null,
          tags: tags.map((t) => t.name).sort(),
          archived: b.archived_at,
          removed: b.deleted_at,
        },
      };
    },

    async reading(bookId) {
      const [r] = await db.select<{
        content_hash: string;
        cfi: string | null;
        progress_pct: number;
        status: string;
        finished_at: string | null;
        last_opened_at: string | null;
        furthest_cfi: string | null;
        furthest_pct: number;
      }>(
        `SELECT b.content_hash, rs.cfi, rs.progress_pct, rs.status, rs.finished_at,
           rs.last_opened_at, rs.furthest_cfi, rs.furthest_pct
         FROM reading_state rs JOIN books b ON b.id = rs.book_id WHERE rs.book_id = ?`,
        [bookId],
      );
      if (!r) return null;
      return {
        key: r.content_hash,
        values: {
          position: { cfi: r.cfi, pct: r.progress_pct },
          status: { status: r.status, finishedAt: r.finished_at },
          opened: r.last_opened_at,
          furthest: { cfi: r.furthest_cfi, pct: r.furthest_pct },
        },
      };
    },

    async annotation(id) {
      const [a] = await db.select<{
        content_hash: string;
        type: string;
        cfi_range: string;
        text: string | null;
        note: string | null;
        colour: string | null;
        created_at: string;
        deleted_at: string | null;
      }>(
        `SELECT b.content_hash, a.type, a.cfi_range, a.text, a.note, a.colour, a.created_at,
           a.deleted_at
         FROM annotations a JOIN books b ON b.id = a.book_id WHERE a.id = ?`,
        [id],
      );
      if (!a) return null;
      return {
        key: id,
        values: {
          book: a.content_hash,
          type: a.type,
          range: a.cfi_range,
          text: a.text,
          note: a.note,
          colour: a.colour,
          created: a.created_at,
          deleted: a.deleted_at,
        },
      };
    },

    async collection(id) {
      const [c] = await db.select<{
        name: string;
        is_smart: number;
        rule_json: string | null;
        created_at: string;
        deleted_at: string | null;
      }>('SELECT name, is_smart, rule_json, created_at, deleted_at FROM collections WHERE id = ?', [
        id,
      ]);
      if (!c) return null;
      return {
        key: id,
        values: {
          name: c.name,
          rule: c.is_smart ? (parseJson(c.rule_json) ?? { match: 'all', conditions: [] }) : null,
          created: c.created_at,
          deleted: c.deleted_at,
        },
      };
    },

    async member(localKey) {
      const [collectionId, bookId] = splitKey(localKey);
      const [m] = await db.select<{ content_hash: string; inside: number }>(
        `SELECT b.content_hash, EXISTS (SELECT 1 FROM collection_books
           WHERE collection_id = ? AND book_id = b.id) AS inside
         FROM books b WHERE b.id = ?`,
        [collectionId, bookId],
      );
      return m ? { key: `${collectionId} ${m.content_hash}`, values: { in: !!m.inside } } : null;
    },

    async setting(localKey) {
      const [scope, key] = splitKey(localKey);
      if (scope !== 'global' || !SYNCED_SETTINGS.includes(key)) return null;
      const [s] = await db.select<{ value_json: string }>(
        'SELECT value_json FROM settings WHERE scope = ? AND key = ?',
        [scope, key],
      );
      return s ? { key: localKey, values: { value: parseJson(s.value_json) } } : null;
    },

    async session(id) {
      const [s] = await db.select<{
        content_hash: string;
        day: string;
        started_at: string;
        ended_at: string;
        active_s: number;
        start_pct: number | null;
        end_pct: number | null;
      }>(
        `SELECT b.content_hash, s.day, s.started_at, s.ended_at, s.active_s, s.start_pct, s.end_pct
         FROM reading_sessions s JOIN books b ON b.id = s.book_id WHERE s.id = ?`,
        [id],
      );
      if (!s) return null;
      return {
        key: id,
        values: {
          session: {
            book: s.content_hash,
            day: s.day,
            startedAt: s.started_at,
            endedAt: s.ended_at,
            activeS: s.active_s,
            startPct: s.start_pct,
            endPct: s.end_pct,
          },
        },
      };
    },
  };

  /**
   * The statements that write an entity's synced fields into the library, or
   * null if it can't be written yet (its book isn't here, or too little of it
   * has arrived). Only fields that have values are written.
   */
  async function place(entity: string, key: string, f: Fields): Promise<Statement[] | null> {
    switch (entity as Entity) {
      case 'book': {
        const book = await bookOf(key);
        if (!book) return null;
        const change: BookDetailChange = {};
        const title = str(f.title)?.trim();
        if (title) change.title = title;
        const description = str(f.description);
        if (description !== null) change.description = description;
        const publisher = str(f.publisher);
        if (publisher !== null) change.publisher = publisher;
        const authors = strings(f.authors);
        if (authors) change.authors = authors;
        if ('series' in f) {
          const s = obj(f.series);
          const name = str(s.name)?.trim();
          change.series = name ? { name, index: num(s.index) } : null;
        }
        const tags = strings(f.tags);
        if (tags) change.tags = tags;
        const statements = Object.keys(change).length
          ? [...hooks.bookDetails(book.id, change, book.language), ...hooks.afterBookDetails]
          : [];
        if ('archived' in f)
          statements.push({
            sql: 'UPDATE books SET archived_at = ? WHERE id = ?',
            params: [str(f.archived), book.id],
          });
        if ('removed' in f)
          statements.push({
            sql: 'UPDATE books SET deleted_at = ? WHERE id = ?',
            params: [str(f.removed), book.id],
          });
        return statements;
      }

      case 'reading': {
        const book = await bookOf(key);
        if (!book) return null;
        const set: string[] = [];
        const params: SqlValue[] = [];
        if ('position' in f) {
          const p = obj(f.position);
          set.push('cfi = ?', 'progress_pct = ?');
          params.push(str(p.cfi), pct(p.pct));
        }
        if ('status' in f) {
          const s = obj(f.status);
          const status = str(s.status);
          if (status === 'unread' || status === 'reading' || status === 'finished') {
            set.push('status = ?', 'finished_at = ?');
            params.push(status, str(s.finishedAt));
          }
        }
        if ('opened' in f) {
          set.push('last_opened_at = ?');
          params.push(str(f.opened));
        }
        if ('furthest' in f) {
          const furthest = asFurthest(f.furthest!);
          set.push('furthest_cfi = ?', 'furthest_pct = ?');
          params.push(furthest.cfi, pct(furthest.pct));
        }
        return [
          { sql: 'INSERT OR IGNORE INTO reading_state (book_id) VALUES (?)', params: [book.id] },
          ...(set.length
            ? [
                {
                  sql: `UPDATE reading_state SET ${set.join(', ')}, updated_at = ${NOW}
                        WHERE book_id = ?`,
                  params: [...params, book.id],
                },
              ]
            : []),
        ];
      }

      case 'annotation': {
        const hash = str(f.book);
        const type = str(f.type);
        const range = str(f.range);
        if (!hash || !range || !(type === 'highlight' || type === 'note' || type === 'bookmark'))
          return null;
        const book = await bookOf(hash);
        if (!book) return null;
        const columns: [string, string, SqlValue][] = [
          ['range', 'cfi_range', range],
          ['text', 'text', str(f.text)],
          ['note', 'note', str(f.note)],
          ['colour', 'colour', str(f.colour)],
          ['deleted', 'deleted_at', str(f.deleted)],
        ];
        const update = columns
          .filter(([field]) => field in f)
          .map(([, c]) => `${c} = excluded.${c}`);
        if (str(f.created)) update.push('created_at = excluded.created_at');
        return [
          {
            sql: `INSERT INTO annotations
                    (id, book_id, type, cfi_range, text, note, colour, deleted_at, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, coalesce(?, ${NOW}))
                  ON CONFLICT (id) DO UPDATE SET ${[...update, `updated_at = ${NOW}`].join(', ')}`,
            params: [key, book.id, type, ...columns.map(([, , v]) => v), str(f.created)],
          },
        ];
      }

      case 'collection': {
        const name = str(f.name);
        if (!name) return null;
        const rule = 'rule' in f && f.rule !== null ? canonical(f.rule!) : null;
        const deleted = str(f.deleted);
        const update = ['name = excluded.name'];
        if ('rule' in f)
          update.push('is_smart = excluded.is_smart', 'rule_json = excluded.rule_json');
        if ('deleted' in f) update.push('deleted_at = excluded.deleted_at');
        // A rename can arrive before the collection's own first change.
        if (str(f.created)) update.push('created_at = excluded.created_at');
        return [
          {
            sql: `INSERT INTO collections (id, name, is_smart, rule_json, deleted_at, created_at)
                  VALUES (?, ?, ?, ?, ?, coalesce(?, ${NOW}))
                  ON CONFLICT (id) DO UPDATE SET ${[...update, `updated_at = ${NOW}`].join(', ')}`,
            params: [key, name, rule ? 1 : 0, rule, deleted, str(f.created)],
          },
          // A deleted collection keeps no books, as on the device that deleted it.
          ...(deleted
            ? [{ sql: 'DELETE FROM collection_books WHERE collection_id = ?', params: [key] }]
            : []),
        ];
      }

      case 'member': {
        const [collectionId, hash] = splitKey(key);
        if (typeof f.in !== 'boolean') return null;
        const [collection] = await db.select<{ deleted_at: string | null }>(
          'SELECT deleted_at FROM collections WHERE id = ?',
          [collectionId],
        );
        const book = await bookOf(hash);
        if (!collection || !book) return null;
        if (!f.in)
          return [
            {
              sql: 'DELETE FROM collection_books WHERE collection_id = ? AND book_id = ?',
              params: [collectionId, book.id],
            },
          ];
        if (collection.deleted_at) return [];
        return [
          {
            // Checked as it runs: the same batch may delete the collection first.
            sql: `INSERT OR IGNORE INTO collection_books (collection_id, book_id, position)
                  SELECT ?, ?, (SELECT coalesce(max(position), -1) + 1 FROM collection_books
                                WHERE collection_id = ?)
                  WHERE NOT EXISTS
                    (SELECT 1 FROM collections WHERE id = ? AND deleted_at IS NOT NULL)`,
            params: [collectionId, book.id, collectionId, collectionId],
          },
        ];
      }

      case 'setting': {
        const [scope, name] = splitKey(key);
        if (scope !== 'global' || !SYNCED_SETTINGS.includes(name) || !('value' in f)) return [];
        return [
          {
            sql: `INSERT INTO settings (scope, key, value_json) VALUES (?, ?, ?)
                  ON CONFLICT (scope, key) DO UPDATE SET value_json = excluded.value_json`,
            params: [scope, name, JSON.stringify(f.value)],
          },
        ];
      }

      case 'session': {
        const s = obj(f.session);
        const hash = str(s.book);
        const day = str(s.day);
        const startedAt = str(s.startedAt);
        const endedAt = str(s.endedAt);
        const activeS = num(s.activeS);
        if (!hash || !day || !startedAt || !endedAt || activeS === null) return null;
        const book = await bookOf(hash);
        if (!book) return null;
        const clamp = (v: Json | undefined) => (num(v) === null ? null : pct(v));
        return [
          {
            sql: `INSERT INTO reading_sessions
                    (id, book_id, day, started_at, ended_at, active_s, start_pct, end_pct)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT (id) DO UPDATE SET day = excluded.day,
                    started_at = excluded.started_at, ended_at = excluded.ended_at,
                    active_s = excluded.active_s, start_pct = excluded.start_pct,
                    end_pct = excluded.end_pct`,
            params: [
              key,
              book.id,
              day,
              startedAt,
              endedAt,
              Math.max(0, Math.round(activeS)),
              clamp(s.startPct),
              clamp(s.endPct),
            ],
          },
          {
            sql: `UPDATE reading_state SET time_read_s =
                    (SELECT coalesce(sum(active_s), 0) FROM reading_sessions WHERE book_id = ?)
                  WHERE book_id = ?`,
            params: [book.id, book.id],
          },
        ];
      }

      default:
        // From a newer version of the app: kept in sync_fields, not written.
        return [];
    }
  }

  /** `place`, recording in `sync_waiting` whether the entity is still to be written. */
  async function placeOrWait(entity: string, key: string, fields: Fields): Promise<Statement[]> {
    const statements = await place(entity, key, fields);
    return statements
      ? [
          ...statements,
          { sql: 'DELETE FROM sync_waiting WHERE entity = ? AND key = ?', params: [entity, key] },
        ]
      : [
          {
            sql: 'INSERT OR IGNORE INTO sync_waiting (entity, key) VALUES (?, ?)',
            params: [entity, key],
          },
        ];
  }

  /** Every synced field of these entities, by entity and key. */
  async function stateOf(keys: { entity: string; key: string }[]) {
    const rows = keys.length
      ? await db.select<{
          entity: string;
          key: string;
          field: string;
          hlc: string;
          value_json: string;
        }>(
          `SELECT f.entity, f.key, f.field, f.hlc, f.value_json FROM sync_fields f
           JOIN json_each(?) j ON f.entity = json_extract(j.value, '$[0]')
             AND f.key = json_extract(j.value, '$[1]')`,
          [JSON.stringify(keys.map((k) => [k.entity, k.key]))],
        )
      : [];
    const state = new Map<string, Versioned>();
    for (const r of rows) state.set(fieldId(r), { hlc: r.hlc, value: parseJson(r.value_json) });
    return state;
  }

  function fieldsOf(state: Map<string, Versioned>, entity: string, key: string): Fields {
    const prefix = `${entity}\u0000${key}\u0000`;
    const fields: Fields = {};
    for (const [id, v] of state)
      if (id.startsWith(prefix)) fields[id.slice(prefix.length)] = v.value;
    return fields;
  }

  const byEntityOrder = (a: { entity: string }, b: { entity: string }) =>
    rank(a.entity) - rank(b.entity);
  const rank = (entity: string) => {
    const i = ENTITY_ORDER.indexOf(entity as Entity);
    return i < 0 ? ENTITY_ORDER.length : i;
  };

  /** Writes what was waiting for books (or collections) that are here now. */
  async function placeWaiting(): Promise<number> {
    let placed = 0;
    // A member may wait on a collection that waits too: a second pass places it.
    for (let pass = 0; pass < 2; pass++) {
      const waiting = (
        await db.select<{ entity: string; key: string }>(`SELECT entity, key FROM sync_waiting w
           WHERE ${WAITING_FOR_A_BOOK_HERE}`)
      ).sort(byEntityOrder);
      if (!waiting.length) break;
      const state = await stateOf(waiting);
      const statements: Statement[] = [];
      let ready = 0;
      for (const { entity, key } of waiting) {
        const s = await place(entity, key, fieldsOf(state, entity, key));
        if (!s) continue;
        ready++;
        statements.push(...s, {
          sql: 'DELETE FROM sync_waiting WHERE entity = ? AND key = ?',
          params: [entity, key],
        });
      }
      if (!ready) break;
      await db.batch(muted(statements));
      placed += ready;
    }
    return placed;
  }

  return {
    /** This device's id in sync. */
    node,

    /**
     * Stamps what the reader changed since the last capture with this
     * device's clock, ready to send. Resolves to how many fields changed.
     */
    async capture(): Promise<number> {
      const dirty = await db.select<{
        entity: Entity;
        local_key: string;
        field: string;
        changed_at: number;
      }>(
        `SELECT entity, local_key, field, changed_at FROM sync_dirty
         ORDER BY changed_at, entity, local_key, field`,
      );
      if (!dirty.length) return 0;
      const device = await node();
      let time = await clock();
      const reads = new Map<string, Promise<Found | null>>();
      const statements: Statement[] = [];
      let changed = 0;
      for (const row of dirty) {
        // Only the mark read here: a change made meanwhile marks the field again.
        statements.push({
          sql: `DELETE FROM sync_dirty
                WHERE entity = ? AND local_key = ? AND field = ? AND changed_at = ?`,
          params: [row.entity, row.local_key, row.field, row.changed_at],
        });
        const id = `${row.entity} ${row.local_key}`;
        let read = reads.get(id);
        if (!read) {
          read = readers[row.entity]?.(row.local_key) ?? Promise.resolve(null);
          reads.set(id, read);
        }
        const found = await read;
        const value = found?.values[row.field];
        if (!found || value === undefined) continue;
        const current = (await stateOf([{ entity: row.entity, key: found.key }])).get(
          fieldId({ entity: row.entity, key: found.key, field: row.field }),
        );

        let next: Json = value;
        if (row.entity === 'reading' && row.field === 'furthest') {
          const now = asFurthest(value);
          const before = current ? asFurthest(current.value) : null;
          if (before && now.pct === before.pct && now.cfi === before.cfi) continue;
          time = tick(time, row.changed_at, device);
          // Only marking the book unread takes the furthest point back.
          const reset = before && now.pct < before.pct ? formatHlc(time) : (before?.reset ?? '');
          next = { cfi: now.cfi, pct: now.pct, reset };
        } else {
          if (current && canonical(current.value) === canonical(value)) continue;
          time = tick(time, row.changed_at, device);
        }
        statements.push(upsertField(row.entity, found.key, row.field, formatHlc(time), next, 1));
        changed++;
      }
      if (time) statements.push(putMeta('clock', formatHlc(time)));
      await db.batch(statements);
      return changed;
    },

    /** Whether the reader has changed anything not yet sent. */
    async hasChanges(): Promise<boolean> {
      const [row] = await db.select<{ n: number }>(
        `SELECT EXISTS (SELECT 1 FROM sync_dirty) OR EXISTS
           (SELECT 1 FROM sync_fields WHERE pending = 1) AS n`,
      );
      return !!row?.n;
    },

    /** This device's changes not yet sent, oldest first, after the time `after`. */
    async pending(after = '', limit = SYNC_PAGE): Promise<SyncOp[]> {
      const rows = await db.select<{
        entity: Entity;
        key: string;
        field: string;
        hlc: string;
        value_json: string;
      }>(
        `SELECT entity, key, field, hlc, value_json FROM sync_fields
         WHERE pending = 1 AND hlc > ? ORDER BY hlc LIMIT ?`,
        [after, limit],
      );
      return rows.map((r) => ({
        entity: r.entity,
        key: r.key,
        field: r.field,
        hlc: r.hlc,
        value: parseJson(r.value_json),
      }));
    },

    /** Marks ops as sent. A field changed again since stays pending. */
    async acknowledge(ops: SyncOp[]): Promise<void> {
      if (!ops.length) return;
      await db.batch(
        ops.map((op) => ({
          sql: `UPDATE sync_fields SET pending = 0
                WHERE entity = ? AND key = ? AND field = ? AND hlc = ?`,
          params: [op.entity, op.key, op.field, op.hlc],
        })),
      );
    },

    /**
     * Merges other devices' changes and writes the ones that win into the
     * library. Applying an op again, or in another order, changes nothing.
     * Resolves to how many fields changed.
     */
    async apply(ops: SyncOp[]): Promise<number> {
      const valid = ops.filter(
        (op) =>
          typeof op.entity === 'string' &&
          typeof op.key === 'string' &&
          typeof op.field === 'string' &&
          typeof op.hlc === 'string' &&
          parseHlc(op.hlc) !== null &&
          op.value !== undefined,
      );
      if (!valid.length) return 0;
      const device = await node();
      let time = await clock();
      const keys = new Map<string, { entity: string; key: string }>();
      for (const op of valid) keys.set(`${op.entity} ${op.key}`, op);
      const state = await stateOf([...keys.values()]);

      const statements: Statement[] = [];
      const touched = new Map<string, { entity: string; key: string }>();
      let changed = 0;
      for (const op of valid) {
        time = receive(time, parseHlc(op.hlc)!, device);
        const id = fieldId(op);
        if (!wins(op.entity, op.field, op, state.get(id))) continue;
        state.set(id, { hlc: op.hlc, value: op.value });
        statements.push(upsertField(op.entity, op.key, op.field, op.hlc, op.value, 0));
        changed++;
        touched.set(`${op.entity} ${op.key}`, op);
      }
      for (const { entity, key } of [...touched.values()].sort(byEntityOrder))
        statements.push(...(await placeOrWait(entity, key, fieldsOf(state, entity, key))));
      if (time) statements.push(putMeta('clock', formatHlc(time)));
      await db.batch(muted(statements));
      if (touched.size) await placeWaiting();
      return changed;
    },

    placeWaiting,

    /**
     * The values this device set that still stand (no other device's change
     * has replaced them), and those of devices it took over (`adopt`): all
     * another device needs of this one's changes.
     */
    async authored(): Promise<SyncOp[]> {
      return standing([await node(), ...(await adopted())]);
    },

    /** The values a device set that still stand here. */
    standingOf: (device: string) => standing([device]),

    /** Devices whose standing values this one now carries in its files (forgotten devices). */
    adopted,

    /** Carries `device`'s standing values from now on, as this device's own are. */
    async adopt(device: string): Promise<void> {
      const known = await adopted();
      if (!known.includes(device))
        await db.batch([putMeta('adopted', JSON.stringify([...known, device]))]);
    },

    /** Where this device is in the server's log; null before the first pull. */
    cursor: () => meta('cursor'),
    async setCursor(cursor: string): Promise<void> {
      await db.batch([putMeta('cursor', cursor)]);
    },
  };
}

export type SyncStore = ReturnType<typeof createSyncStore>;
