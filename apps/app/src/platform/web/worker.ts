/// <reference lib="webworker" />
/**
 * Dedicated worker that owns the web database and book storage. OPFS sync
 * access handles, which both need for decent write speed, exist only in
 * workers.
 *
 * Requests run strictly one at a time, so a batch's BEGIN…COMMIT can never
 * interleave with another request.
 */
import SQLiteESMFactory from '@journeyapps/wa-sqlite/dist/wa-sqlite.mjs';
import wasmUrl from '@journeyapps/wa-sqlite/dist/wa-sqlite.wasm?url';
import * as SQLite from '@journeyapps/wa-sqlite';
import { OPFSCoopSyncVFS } from '@journeyapps/wa-sqlite/src/examples/OPFSCoopSyncVFS.js';
import type { Row, SqlValue, Statement } from '@yuga/db';
import { isValidStoragePath } from '../types.ts';
import type { WorkerMessage, WorkerReply, WorkerRequest } from './protocol.ts';

const DB_NAME = 'yuga.db';

const ready = (async () => {
  try {
    await navigator.storage.getDirectory();
  } catch {
    throw new Error(
      'This browser is not letting Yuga Reader store files, so your library cannot be saved. ' +
        'This happens in private browsing windows; open the site in a normal window.',
    );
  }
  const module = await SQLiteESMFactory({ locateFile: () => wasmUrl });
  const sqlite3 = SQLite.Factory(module);
  const vfs = await OPFSCoopSyncVFS.create('yuga-opfs', module);
  sqlite3.vfs_register(vfs, true);
  const db = await sqlite3.open_v2(DB_NAME);
  await sqlite3.exec(db, 'PRAGMA foreign_keys = ON');
  // Up to 32 MiB of pages in memory (SQLite's default is 2 MiB). Reading a
  // page from OPFS costs far more than native disk I/O: with the default, a
  // search of a 10,000-book library re-reads most of the database and takes
  // ~200 ms; with this it takes ~5 ms.
  await sqlite3.exec(db, 'PRAGMA cache_size = -32768');
  return { sqlite3, db };
})();

async function run(sql: string, params: SqlValue[], collect: boolean): Promise<Row[]> {
  const { sqlite3, db } = await ready;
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
  const { sqlite3, db } = await ready;
  await sqlite3.exec(db, 'BEGIN');
  try {
    for (const s of statements) await run(s.sql, s.params ?? [], false);
    await sqlite3.exec(db, 'COMMIT');
  } catch (e) {
    await sqlite3.exec(db, 'ROLLBACK');
    throw e;
  }
}

async function fileHandle(path: string, create: boolean) {
  if (!isValidStoragePath(path)) throw new Error(`Invalid storage path \`${path}\``);
  const [area, name] = path.split('/') as [string, string];
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(area, { create });
  return dir.getFileHandle(name, { create });
}

async function handle(req: WorkerRequest): Promise<unknown> {
  switch (req.op) {
    case 'select':
      return run(req.sql, req.params, true);
    case 'execute': {
      await run(req.sql, req.params, false);
      const { sqlite3, db } = await ready;
      return sqlite3.changes(db);
    }
    case 'batch':
      return batch(req.statements);
    case 'storageWrite': {
      const access = await (await fileHandle(req.path, true)).createSyncAccessHandle();
      try {
        access.truncate(0);
        access.write(req.bytes, { at: 0 });
        access.flush();
      } finally {
        access.close();
      }
      return undefined;
    }
    case 'storageRead': {
      const file = await (await fileHandle(req.path, false)).getFile();
      return new Uint8Array(await file.arrayBuffer());
    }
    case 'storageRemove': {
      if (!isValidStoragePath(req.path)) throw new Error(`Invalid storage path \`${req.path}\``);
      const [area, name] = req.path.split('/') as [string, string];
      const root = await navigator.storage.getDirectory();
      try {
        await (await root.getDirectoryHandle(area)).removeEntry(name);
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'NotFoundError')) throw e;
      }
      return undefined;
    }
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
