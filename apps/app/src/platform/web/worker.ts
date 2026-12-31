/// <reference lib="webworker" />
/**
 * Dedicated worker that owns the web database: in memory, filled from the
 * library folder (ADR-0013). An older Yuga kept it in OPFS, whose sync
 * access handles exist only in workers; that one is opened only to move it.
 *
 * Requests run strictly one at a time, so a batch's BEGIN…COMMIT can never
 * interleave with another request.
 */
import SQLiteESMFactory from '@journeyapps/wa-sqlite/dist/wa-sqlite.mjs';
import wasmUrl from '@journeyapps/wa-sqlite/dist/wa-sqlite.wasm?url';
import * as SQLite from '@journeyapps/wa-sqlite';
import { MemoryVFS } from '@journeyapps/wa-sqlite/src/examples/MemoryVFS.js';
import { OPFSCoopSyncVFS } from '@journeyapps/wa-sqlite/src/examples/OPFSCoopSyncVFS.js';
import type { Row, SqlValue, Statement } from '@yuga/db';
import { isValidStoragePath } from '../types.ts';
import type { WorkerMessage, WorkerReply, WorkerRequest } from './protocol.ts';

/** Where an older Yuga kept the library in the browser (OPFS), with covers in `covers/`. */
const LEGACY_DB = 'yuga.db';
const LEGACY_FILES = [LEGACY_DB, `${LEGACY_DB}-journal`, `${LEGACY_DB}-wal`];
const LEGACY_COVERS = 'covers';
const OPFS_VFS = 'yuga-opfs';

const sqlite = (async () => {
  const module = await SQLiteESMFactory({ locateFile: () => wasmUrl });
  const sqlite3 = SQLite.Factory(module);
  // In-memory databases still need a VFS, for time and randomness.
  sqlite3.vfs_register(await MemoryVFS.create('yuga-memory', module), true);
  return { sqlite3, module };
})();

let opfsRegistered = false;
/** Requests run one at a time (see the queue below), so no two open at once. */
let current: { sqlite3: SQLiteAPI; db: number } | null = null;
const ready = async () => current ?? (await openDatabase()).handle;

async function opfsRoot(): Promise<FileSystemDirectoryHandle | null> {
  try {
    return await navigator.storage.getDirectory();
  } catch {
    return null; // A private window: there is no old library to move.
  }
}

async function legacyExists(): Promise<boolean> {
  const root = await opfsRoot();
  if (!root) return false;
  try {
    await root.getFileHandle(LEGACY_DB);
    return true;
  } catch {
    return false;
  }
}

/**
 * The library's database for this page (ADR-0013): empty, in memory, to be
 * filled from the library folder; or the old one in OPFS while it is there,
 * for the app to move it into the folder.
 */
async function openDatabase() {
  const { sqlite3, module } = await sqlite;
  if (current) await sqlite3.close(current.db);
  current = null;
  const legacy = await legacyExists();
  let db: number;
  if (legacy) {
    if (!opfsRegistered) {
      sqlite3.vfs_register(await OPFSCoopSyncVFS.create(OPFS_VFS, module), false);
      opfsRegistered = true;
    }
    db = await sqlite3.open_v2(
      LEGACY_DB,
      SQLite.SQLITE_OPEN_CREATE | SQLite.SQLITE_OPEN_READWRITE,
      OPFS_VFS,
    );
    // Up to 32 MiB of pages in memory (SQLite's default is 2 MiB): reading a
    // page from OPFS costs far more than native disk I/O.
    await sqlite3.exec(db, 'PRAGMA cache_size = -32768');
  } else {
    db = await sqlite3.open_v2(':memory:');
  }
  await sqlite3.exec(db, 'PRAGMA foreign_keys = ON');
  const handle = { sqlite3, db };
  current = handle;
  return { handle, legacy };
}

/** Deletes the old library once moved; the database is then empty, in memory. */
async function dropLegacy() {
  const { sqlite3 } = await sqlite;
  if (current) await sqlite3.close(current.db);
  current = null;
  const db = await sqlite3.open_v2(':memory:');
  await sqlite3.exec(db, 'PRAGMA foreign_keys = ON');
  current = { sqlite3, db };
  const root = await opfsRoot();
  if (!root) return;
  for (const name of [...LEGACY_FILES, LEGACY_COVERS]) {
    try {
      await root.removeEntry(name, { recursive: true });
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
    }
  }
}

async function run(sql: string, params: SqlValue[], collect: boolean): Promise<Row[]> {
  const { sqlite3, db } = await ready();
  const rows: Row[] = [];
  let count = 0;
  for await (const stmt of sqlite3.statements(db, sql)) {
    if (++count > 1 && params.length) {
      throw new Error('A statement with parameters must be a single statement');
    }
    if (params.length) sqlite3.bind_collection(stmt, params);
    const columns = sqlite3.column_names(stmt);
    while ((await sqlite3.step(stmt)) === SQLite.SQLITE_ROW) {
      if (!collect) continue;
      const values = sqlite3.row(stmt);
      const row: Row = {};
      columns.forEach((c, i) => {
        const v = values[i];
        if (v instanceof Uint8Array || Array.isArray(v))
          throw new Error('Blob columns are not supported');
        row[c] = typeof v === 'bigint' ? Number(v) : (v ?? null);
      });
      rows.push(row);
    }
  }
  return rows;
}

async function batch(statements: Statement[]) {
  const { sqlite3, db } = await ready();
  await sqlite3.exec(db, 'BEGIN');
  try {
    for (const s of statements) await run(s.sql, s.params ?? [], false);
    await sqlite3.exec(db, 'COMMIT');
  } catch (e) {
    await sqlite3.exec(db, 'ROLLBACK');
    throw e;
  }
}

/** An old cover, from where an older Yuga kept them (OPFS `covers/`), to move it. */
async function legacyCover(path: string): Promise<Uint8Array> {
  if (!isValidStoragePath(path)) throw new Error(`Invalid storage path \`${path}\``);
  const [area, name] = path.split('/') as [string, string];
  const root = await navigator.storage.getDirectory();
  const file = await (await (await root.getDirectoryHandle(area)).getFileHandle(name)).getFile();
  return new Uint8Array(await file.arrayBuffer());
}

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.op) {
    case 'select':
      return run(req.sql, req.params, true);
    case 'execute': {
      await run(req.sql, req.params, false);
      const { sqlite3, db } = await ready();
      return sqlite3.changes(db);
    }
    case 'batch':
      return batch(req.statements);
    case 'open':
      return { legacy: (await openDatabase()).legacy };
    case 'dropLegacy':
      return dropLegacy();
    case 'legacyCover':
      return legacyCover(req.path);
  }
}

let queue: Promise<unknown> = Promise.resolve();

self.onmessage = (event: MessageEvent<WorkerMessage>) => {
  const { id, ...req } = event.data;
  queue = queue.then(async () => {
    let reply: WorkerReply;
    try {
      reply = { id, ok: true, value: await handle(req) };
    } catch (e) {
      reply = { id, ok: false, error: e instanceof Error ? e.message : String(e) };
    }
    const transfer = reply.ok && reply.value instanceof Uint8Array ? [reply.value.buffer] : [];
    self.postMessage(reply, { transfer });
  });
};
