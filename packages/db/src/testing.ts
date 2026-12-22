/**
 * Test helpers: an in-memory `Database` on Node's built-in SQLite, and the
 * contract suite every `Database` implementation must pass
 * (docs/DEVELOPMENT_PLAN.md §6.3). Node-only: never import from app code.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Database, Row, SqlValue, Statement } from './database.ts';
import { migrate } from './migrate.ts';
import type { Migration } from './migrations.ts';

export function createMemoryDatabase(): Database {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const bind = (params: SqlValue[] = []) => params as SQLInputValue[];
  const run = ({ sql, params }: Statement) => {
    if (params?.length) db.prepare(sql).run(...bind(params));
    else db.exec(sql);
  };
  // Serialise calls, as the real implementations do.
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => T): Promise<T> => {
    const next = queue.then(fn);
    queue = next.catch(() => undefined);
    return next;
  };
  return {
    select: <T extends Row>(sql: string, params?: SqlValue[]) =>
      enqueue(() => db.prepare(sql).all(...bind(params)) as T[]),
    execute: (sql, params) => enqueue(() => Number(db.prepare(sql).run(...bind(params)).changes)),
    batch: (statements) =>
      enqueue(() => {
        db.exec('BEGIN');
        try {
          statements.forEach(run);
          db.exec('COMMIT');
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      }),
  };
}

/** Registers the shared `Database` contract tests for one implementation. */
export function describeDatabaseContract(name: string, create: () => Promise<Database> | Database) {
  describe(`Database contract: ${name}`, () => {
    it('round-trips strings, integers, reals and null', async () => {
      const db = await create();
      await db.execute('CREATE TABLE t (s TEXT, i INTEGER, r REAL, n TEXT)');
      expect(
        await db.execute('INSERT INTO t VALUES (?, ?, ?, ?)', ['héllo ✓', 42, 1.5, null]),
      ).toBe(1);
      expect(await db.select('SELECT * FROM t')).toEqual([
        { s: 'héllo ✓', i: 42, r: 1.5, n: null },
      ]);
    });

    it('reports rows changed', async () => {
      const db = await create();
      await db.batch([{ sql: 'CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1), (2), (3);' }]);
      expect(await db.execute('UPDATE t SET x = x + 1 WHERE x > ?', [1])).toBe(2);
    });

    it('rolls back a failed batch completely', async () => {
      const db = await create();
      await db.execute('CREATE TABLE t (x INTEGER PRIMARY KEY)');
      await expect(
        db.batch([
          { sql: 'INSERT INTO t VALUES (?)', params: [1] },
          { sql: 'INSERT INTO t VALUES (?)', params: [1] },
        ]),
      ).rejects.toThrow();
      expect(await db.select('SELECT * FROM t')).toEqual([]);
      // The connection is usable afterwards.
      await db.execute('INSERT INTO t VALUES (?)', [2]);
      expect(await db.select('SELECT x FROM t')).toEqual([{ x: 2 }]);
    });

    it('enforces foreign keys', async () => {
      const db = await create();
      await db.batch([
        { sql: 'CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (p TEXT REFERENCES p (id));' },
      ]);
      await expect(db.execute('INSERT INTO c VALUES (?)', ['missing'])).rejects.toThrow();
    });

    it('applies the real migrations once, including FTS5', async () => {
      const db = await create();
      expect((await migrate(db)).length).toBeGreaterThan(0);
      expect(await migrate(db)).toEqual([]);
      await db.execute('INSERT INTO books_fts (book_id, title) VALUES (?, ?)', [
        'b1',
        'Café Society',
      ]);
      expect(
        await db.select('SELECT book_id FROM books_fts WHERE books_fts MATCH ?', ['cafe']),
      ).toEqual([{ book_id: 'b1' }]);
    });

    it('leaves the schema unchanged when a migration fails', async () => {
      const db = await create();
      const bad: Migration[] = [
        { version: 1, name: 'ok', sql: 'CREATE TABLE a (x INTEGER);' },
        { version: 2, name: 'bad', sql: 'CREATE TABLE b (x INTEGER); NOT VALID SQL;' },
      ];
      await expect(migrate(db, bad)).rejects.toThrow();
      expect(await db.select('SELECT version FROM schema_migrations')).toEqual([{ version: 1 }]);
      expect(await db.select("SELECT name FROM sqlite_master WHERE name = 'b'")).toEqual([]);
    });
  });
}
