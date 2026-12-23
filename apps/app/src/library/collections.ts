/**
 * Collections: named groups of books. A manual collection holds the books put
 * in it (`collection_books`); a smart one holds whichever books match its rule
 * when it is shown, so it stays current as books are tagged, read or edited.
 */
import type { Database, SqlValue } from '@yuga/db';
import { uuidv7 } from './ids.ts';

export type RuleCondition =
  | { field: 'status'; is: 'unread' | 'reading' | 'finished' }
  | { field: 'tag'; is: string }
  | { field: 'author' | 'series' | 'title'; contains: string };

export interface SmartRule {
  /** Whether a book must meet all conditions or any one of them. */
  match: 'all' | 'any';
  conditions: RuleCondition[];
}

export interface Collection {
  id: string;
  name: string;
  /** The rule of a smart collection; null for a manual one. */
  rule: SmartRule | null;
}

/** Thrown for a collection that cannot be saved as given. */
export class CollectionError extends Error {
  override name = 'CollectionError';
}

const STATUSES = ['unread', 'reading', 'finished'] as const;
const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

const clean = (text: string) => text.trim().replace(/\s+/g, ' ');

/** A rule with blank conditions dropped. Throws if nothing is left to match. */
export function normalizeRule(rule: SmartRule): SmartRule {
  const conditions = rule.conditions.flatMap((c): RuleCondition[] => {
    if (c.field === 'status') return STATUSES.includes(c.is) ? [c] : [];
    if (c.field === 'tag') return clean(c.is) ? [{ field: 'tag', is: clean(c.is) }] : [];
    return clean(c.contains) ? [{ field: c.field, contains: clean(c.contains) }] : [];
  });
  if (!conditions.length) throw new CollectionError('A smart collection needs at least one rule.');
  return { match: rule.match === 'any' ? 'any' : 'all', conditions };
}

/** Parses a stored rule; null if it is missing or unusable. */
function parseRule(json: string | null): SmartRule | null {
  if (!json) return null;
  try {
    return normalizeRule(JSON.parse(json) as SmartRule);
  } catch {
    return null;
  }
}

/** `%text%` for LIKE, with LIKE's own wildcards in `text` matched literally. */
const likeContains = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * The rule as a WHERE condition over `books b` left-joined to
 * `reading_state rs`. "Contains" ignores case for ASCII letters (SQLite's LIKE).
 */
export function ruleSql(rule: SmartRule): { sql: string; params: SqlValue[] } {
  const parts: string[] = [];
  const params: SqlValue[] = [];
  for (const c of rule.conditions) {
    if (c.field === 'status') {
      parts.push("coalesce(rs.status, 'unread') = ?");
      params.push(c.is);
    } else if (c.field === 'tag') {
      parts.push(`EXISTS (SELECT 1 FROM book_tags bt JOIN tags t ON t.id = bt.tag_id
                  WHERE bt.book_id = b.id AND t.name = ? COLLATE NOCASE)`);
      params.push(c.is);
    } else if (c.field === 'author') {
      parts.push(`EXISTS (SELECT 1 FROM book_authors ba JOIN authors a ON a.id = ba.author_id
                  WHERE ba.book_id = b.id AND a.name LIKE ? ESCAPE '\\')`);
      params.push(likeContains(c.contains));
    } else if (c.field === 'series') {
      parts.push(`EXISTS (SELECT 1 FROM book_series bs JOIN series s ON s.id = bs.series_id
                  WHERE bs.book_id = b.id AND s.name LIKE ? ESCAPE '\\')`);
      params.push(likeContains(c.contains));
    } else {
      parts.push("b.title LIKE ? ESCAPE '\\'");
      params.push(likeContains(c.contains));
    }
  }
  return { sql: `(${parts.join(rule.match === 'any' ? ' OR ' : ' AND ')})`, params };
}

/**
 * Which books a collection shows, as a WHERE condition; null if there is no
 * such collection (deleted, or never existed).
 */
export async function collectionFilter(
  db: Database,
  collectionId: string,
): Promise<{ sql: string; params: SqlValue[] } | null> {
  const [row] = await db.select<{ is_smart: number; rule_json: string | null }>(
    'SELECT is_smart, rule_json FROM collections WHERE id = ? AND deleted_at IS NULL',
    [collectionId],
  );
  if (!row) return null;
  if (!row.is_smart) {
    return {
      sql: 'b.id IN (SELECT book_id FROM collection_books WHERE collection_id = ?)',
      params: [collectionId],
    };
  }
  const rule = parseRule(row.rule_json);
  // A rule that no longer parses matches nothing rather than everything.
  return rule ? ruleSql(rule) : { sql: '0', params: [] };
}

export function createCollections(db: Database) {
  function validName(name: string) {
    const n = clean(name);
    if (!n) throw new CollectionError('A collection needs a name.');
    return n;
  }

  async function get(id: string): Promise<Collection | null> {
    const [row] = await db.select<{
      id: string;
      name: string;
      is_smart: number;
      rule_json: string | null;
    }>(
      'SELECT id, name, is_smart, rule_json FROM collections WHERE id = ? AND deleted_at IS NULL',
      [id],
    );
    return row
      ? {
          id: row.id,
          name: row.name,
          rule: row.is_smart
            ? (parseRule(row.rule_json) ?? { match: 'all', conditions: [] })
            : null,
        }
      : null;
  }

  return {
    async list(): Promise<Collection[]> {
      const rows = await db.select<{ id: string }>(
        'SELECT id FROM collections WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE, id',
      );
      return (await Promise.all(rows.map((r) => get(r.id)))).filter((c) => c !== null);
    },

    get,

    /** A manual collection when `rule` is null, a smart one otherwise. */
    async create(name: string, rule: SmartRule | null): Promise<Collection> {
      const id = uuidv7();
      const valid = rule && normalizeRule(rule);
      await db.execute(
        'INSERT INTO collections (id, name, is_smart, rule_json) VALUES (?, ?, ?, ?)',
        [id, validName(name), valid ? 1 : 0, valid ? JSON.stringify(valid) : null],
      );
      return (await get(id))!;
    },

    /** Renames a collection, and replaces a smart one's rule. A manual one stays manual. */
    async update(id: string, name: string, rule: SmartRule | null): Promise<Collection> {
      const current = await get(id);
      if (!current) throw new CollectionError('This collection no longer exists.');
      const valid = current.rule ? normalizeRule(rule ?? current.rule) : null;
      await db.execute(
        `UPDATE collections SET name = ?, rule_json = ?, updated_at = ${NOW} WHERE id = ?`,
        [validName(name), valid ? JSON.stringify(valid) : null, id],
      );
      return (await get(id))!;
    },

    /** Deletes the collection, not its books. Kept as a soft delete, for sync (Phase 4). */
    async remove(id: string): Promise<void> {
      await db.batch([
        { sql: 'DELETE FROM collection_books WHERE collection_id = ?', params: [id] },
        {
          sql: `UPDATE collections SET deleted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`,
          params: [id],
        },
      ]);
    },

    /** The manual collections a book is in. */
    async ofBook(bookId: string): Promise<string[]> {
      const rows = await db.select<{ collection_id: string }>(
        `SELECT cb.collection_id FROM collection_books cb
         JOIN collections c ON c.id = cb.collection_id
         WHERE cb.book_id = ? AND c.deleted_at IS NULL`,
        [bookId],
      );
      return rows.map((r) => r.collection_id);
    },

    /** Puts books in a manual collection (or takes them out); smart ones refuse. */
    async setMembership(collectionId: string, bookIds: string[], member: boolean) {
      const collection = await get(collectionId);
      if (!collection) throw new CollectionError('This collection no longer exists.');
      if (collection.rule)
        throw new CollectionError('Books join a smart collection by matching its rule.');
      // One statement for any number of books; the ones added keep their order.
      const ids = JSON.stringify([...new Set(bookIds)]);
      await db.batch([
        member
          ? {
              sql: `INSERT OR IGNORE INTO collection_books (collection_id, book_id, position)
                    SELECT ?, b.id, (SELECT coalesce(max(position), -1) + 1 FROM collection_books
                                     WHERE collection_id = ?) + j.key
                    FROM json_each(?) j JOIN books b ON b.id = j.value`,
              params: [collectionId, collectionId, ids],
            }
          : {
              sql: `DELETE FROM collection_books
                    WHERE collection_id = ? AND book_id IN (SELECT value FROM json_each(?))`,
              params: [collectionId, ids],
            },
        { sql: `UPDATE collections SET updated_at = ${NOW} WHERE id = ?`, params: [collectionId] },
      ]);
    },
  };
}

export type Collections = ReturnType<typeof createCollections>;
