/**
 * A library as one file: `.yuga-sync/<device>/library.json` in the library
 * folder (ADR-0013). The app keeps nothing of the library itself: each start
 * loads the device's snapshot into an empty in-memory database, then reads
 * the change files written since (`replayFolder`).
 *
 * Every table is in it but the search index, which is rebuilt from the
 * books, and the database's own bookkeeping. Sync's tables are in it too, so
 * merging carries on where it left off.
 */
import { migrate, migrations, type Database, type SqlValue, type Statement } from '@yuga/db';
import { muted } from '../sync/mute.ts';
import { refreshSearchRows } from './library.ts';

export const LIBRARY_FILE = 'library.json';

export interface LibrarySnapshot {
  v: 1;
  /** The schema version the rows are in (the latest migration applied). */
  schema: number;
  /** The device that wrote it. */
  device: string;
  /** This device's last change file when it was written: replay reads its own from after it. */
  own: number;
  tables: Record<string, { columns: string[]; rows: SqlValue[][] }>;
}

/** A snapshot from a newer Yuga than this one: its rows may not fit this one's tables. */
export class NewerLibraryError extends Error {
  constructor() {
    super(
      'This library was saved by a newer version of Yuga Reader. Update Yuga Reader to open it.',
    );
    this.name = 'NewerLibraryError';
  }
}

const LATEST = Math.max(...migrations.map((m) => m.version));

/** Not the library's: rebuilt, or the database's own, or this device's alone. */
const LEFT_OUT = /^(sqlite_|schema_migrations$|books_fts|sync_mute$)/;
/** Kept by the platform (`deviceId`), not in the library. */
const LEFT_OUT_ROWS: Record<string, string> = { sync_meta: "key <> 'node'" };

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

async function schemaVersion(db: Database): Promise<number> {
  const [ledger] = await db.select(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'",
  );
  if (!ledger) return 0;
  const [row] = await db.select<{ v: number | null }>(
    'SELECT max(version) AS v FROM schema_migrations',
  );
  return row?.v ?? 0;
}

/** The library's tables and rows, as a snapshot without its device details. */
export async function dumpLibrary(
  db: Database,
): Promise<Pick<LibrarySnapshot, 'v' | 'schema' | 'tables'>> {
  const names = await db.select<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  );
  const tables: LibrarySnapshot['tables'] = {};
  for (const { name } of names) {
    if (LEFT_OUT.test(name)) continue;
    const columns = (
      await db.select<{ name: string }>('SELECT name FROM pragma_table_info(?) ORDER BY cid', [
        name,
      ])
    ).map((c) => c.name);
    const where = LEFT_OUT_ROWS[name] ? ` WHERE ${LEFT_OUT_ROWS[name]}` : '';
    const rows = await db.select(
      `SELECT ${columns.map(quote).join(', ')} FROM ${quote(name)}${where}`,
    );
    tables[name] = { columns, rows: rows.map((r) => columns.map((c) => r[c] as SqlValue)) };
  }
  return { v: 1, schema: await schemaVersion(db), tables };
}

/** Rows inserted per statement: the rows go in as one JSON parameter. */
const ROWS_PER_INSERT = 2000;

/**
 * Loads a snapshot into an empty database: migrated to the snapshot's schema,
 * filled, then migrated the rest of the way. Sync records none of it as a
 * change. Throws `NewerLibraryError` for a snapshot this Yuga can't read.
 */
export async function restoreLibrary(db: Database, snapshot: LibrarySnapshot): Promise<void> {
  if (snapshot.v !== 1 || !Number.isInteger(snapshot.schema) || !snapshot.tables)
    throw new Error('The library file is not one Yuga Reader can read.');
  if (snapshot.schema > LATEST) throw new NewerLibraryError();
  if ((await schemaVersion(db)) > snapshot.schema)
    throw new Error('A snapshot only goes into a database not yet past its schema.');
  await migrate(
    db,
    migrations.filter((m) => m.version <= snapshot.schema),
  );

  const known = new Set(
    (await db.select<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")).map(
      (t) => t.name,
    ),
  );
  const statements: Statement[] = [];
  for (const [name, { columns, rows }] of Object.entries(snapshot.tables)) {
    if (LEFT_OUT.test(name) || !known.has(name) || !rows.length) continue;
    const picks = columns.map((_, i) => `json_extract(value, '$[${i}]')`).join(', ');
    const sql = `INSERT INTO ${quote(name)} (${columns.map(quote).join(', ')})
                 SELECT ${picks} FROM json_each(?)`;
    for (let at = 0; at < rows.length; at += ROWS_PER_INSERT)
      statements.push({ sql, params: [JSON.stringify(rows.slice(at, at + ROWS_PER_INSERT))] });
  }
  if (snapshot.tables.sync_meta)
    statements.push({ sql: "DELETE FROM sync_meta WHERE key = 'node'" });
  await db.batch([
    // Rows go in table by table, not parents first: their references are checked at the end.
    { sql: 'PRAGMA defer_foreign_keys = ON' },
    // Before sync's tables (schema 5), there were no triggers to mute.
    ...(known.has('sync_mute') ? muted(statements) : statements),
    ...refreshSearchRows('SELECT id FROM books', []),
  ]);
  await migrate(db);
}
