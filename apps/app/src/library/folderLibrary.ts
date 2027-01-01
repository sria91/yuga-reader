/**
 * The library lives in the library folder (ADR-0013): this device's snapshot
 * in `.yuga-sync/<device>/library.json`, and every device's changes in their
 * change files beside it (ADR-0012). The app keeps none of it: each start
 * loads the snapshot into an empty in-memory database and catches up on the
 * change files written since, this device's own included.
 */
import { migrate, type Database, type Statement } from '@yuga/db';
import type { SyncFiles } from '../platform/types.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import { formatHlc, parseHlc } from '../sync/hlc.ts';
import { muted } from '../sync/mute.ts';
import type { SyncStore } from '../sync/store.ts';
import { LAST_SCAN, type LastScan } from './library.ts';
import { dumpLibrary, LIBRARY_FILE, restoreLibrary, type LibrarySnapshot } from './snapshot.ts';

export interface LoadedLibrary {
  /** Whether this device had saved a library in the folder before. */
  found: boolean;
  /**
   * The device whose library this one started from, on its first start: one
   * that had scanned the whole folder. Null if it had its own, or none could be copied.
   */
  copiedFrom: string | null;
  /** Changes read from change files written after the snapshot. */
  caughtUp: number;
}

const snapshotPath = (device: string) => `${device}/${LIBRARY_FILE}`;

/**
 * The setting naming the devices whose folders this library's covers are
 * still read from (`copyCovers`): the one it was copied from, then those that
 * one was still copying its covers from, and so on.
 */
export const COPIED_FROM = 'copied-from';

export interface LoadOptions {
  /**
   * Whether `LibrarySource` refs are the books' paths (`refsArePaths`): a
   * copied library keeps its books' places then, and a scan finds them
   * without reading them. Otherwise the scan finds them by path.
   */
  refsArePaths?: boolean;
}

/**
 * Fills an empty database with this device's library from the folder: its
 * snapshot, then every change file after it. Without a snapshot (a new
 * device, or one that never saved), it starts from another device's library
 * that saw the whole folder (`copyLibrary`), or else from the change files alone.
 */
export async function loadLibrary(
  db: Database,
  sync: SyncStore,
  files: SyncFiles,
  options: LoadOptions = {},
): Promise<LoadedLibrary> {
  const device = await sync.node();
  const path = snapshotPath(device);
  const list = await files.list();
  const listed = list.some((f) => f.path === path);
  let snapshot: LibrarySnapshot | null = null;
  let copiedFrom: string | null = null;
  if (!listed) {
    const copied = await copyLibrary(db, files, list, device, options);
    if (copied) copiedFrom = copied.from;
    else await migrate(db);
  } else {
    const text = await files.read(path);
    try {
      snapshot = JSON.parse(text) as LibrarySnapshot;
    } catch {
      throw new Error(
        'The library in the folder could not be read: it may still be downloading. Try again in a moment.',
      );
    }
  }
  if (snapshot) await restoreLibrary(db, snapshot);

  // Every device's files from where the snapshot left them; this device's own
  // from its last file then (none, without a snapshot: all of them).
  let cursor = withOwn(await sync.cursor(), device, snapshot?.own ?? 0);
  const transport = folderTransport(files, device, { includeSelf: true, listed: list });
  let caughtUp = 0;
  for (;;) {
    const page = await transport.pull(cursor);
    caughtUp += await sync.apply(page.ops);
    cursor = page.cursor;
    await sync.setCursor(cursor);
    if (!page.more) break;
  }
  return { found: snapshot !== null, copiedFrom, caughtUp };
}

/**
 * Starts a new device's library from another device's, so it need not read
 * every book again: of the devices whose last scan saw the whole folder
 * (`DeviceAbout.scanned`), the most recent. What was that device's alone
 * goes: its place in sync, its changes still to send (it sends them), and
 * where it found the files; the next scan finds them here by path, and
 * takes a book's details as read if its file is the size it was.
 *
 * Resolves to null, leaving the database as it was, if there is none to copy
 * or it can't be read.
 */
async function copyLibrary(
  db: Database,
  files: SyncFiles,
  list: { path: string }[],
  device: string,
  options: LoadOptions,
): Promise<{ from: string } | null> {
  const others = new Set(
    list
      .map((f) => f.path.split('/'))
      .filter(([id, name]) => id && id !== device && name === LIBRARY_FILE)
      .map(([id]) => id!),
  );
  const complete: { id: string; at: string }[] = [];
  for (const id of others) {
    if (!list.some((f) => f.path === `${id}/${ABOUT_FILE}`)) continue;
    try {
      const about = JSON.parse(await files.read(`${id}/${ABOUT_FILE}`)) as Partial<DeviceAbout>;
      if (about.scanned?.complete === true && typeof about.scanned.at === 'string')
        complete.push({ id, at: about.scanned.at });
    } catch {
      // Unreadable (still downloading, say): not one to copy.
    }
  }
  complete.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));

  for (const { id } of complete) {
    let snapshot: LibrarySnapshot;
    try {
      snapshot = JSON.parse(await files.read(snapshotPath(id))) as LibrarySnapshot;
    } catch {
      continue;
    }
    try {
      await restoreLibrary(db, snapshot);
    } catch {
      // A newer Yuga's, or not a library: its rows went in as one batch, so none are in; try
      // the next (one at an older schema than got applied fails the same way), else start empty.
      continue;
    }
    await db.batch(adoptCopy(snapshot, id, device, options));
    return { from: id };
  }
  return null;
}

/** The statements that make a restored copy of `from`'s library this device's own. */
function adoptCopy(
  snapshot: LibrarySnapshot,
  from: string,
  device: string,
  { refsArePaths = false }: LoadOptions,
): Statement[] {
  const meta = snapshot.tables.sync_meta;
  const value = (key: string) => {
    if (!meta) return null;
    const k = meta.columns.indexOf('key');
    const v = meta.columns.indexOf('value');
    const row = meta.rows.find((r) => r[k] === key);
    return typeof row?.[v] === 'string' ? row[v] : null;
  };
  // Where it was in every device's files, its own up to its snapshot: read on from there.
  let cursor: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(value('cursor') ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      cursor = parsed as Record<string, unknown>;
  } catch {
    // From the start.
  }
  cursor = { ...cursor, [from]: snapshot.own };
  delete cursor[device];
  const clock = parseHlc(value('clock') ?? '');

  // Covers from its folder, and from those its own covers were still coming from.
  const sources = [from, ...copiedFromValue(settingOf(snapshot, COPIED_FROM))].filter(
    (d, i, all) => d !== device && all.indexOf(d) === i,
  );

  const put = (key: string, v: string): Statement => ({
    sql: 'INSERT INTO sync_meta (key, value) VALUES (?, ?)',
    params: [key, v],
  });
  return muted([
    // Its id isn't in the snapshot; the devices it took over from stay taken over.
    { sql: "DELETE FROM sync_meta WHERE key <> 'adopted'" },
    put('cursor', JSON.stringify(cursor)),
    ...(clock ? [put('clock', formatHlc({ ...clock, node: device }))] : []),
    // Its changes not yet sent are its to send.
    { sql: 'UPDATE sync_fields SET pending = 0 WHERE pending <> 0' },
    { sql: 'DELETE FROM sync_dirty' },
    // Its files' places: the same paths here, but not its refs (Android's are its own).
    {
      sql: `UPDATE books SET file_mtime = NULL, file_ref = ${refsArePaths ? 'file_path' : 'NULL'}`,
    },
    // This device hasn't scanned yet.
    { sql: "DELETE FROM settings WHERE scope = 'global' AND key = ?", params: [LAST_SCAN] },
    {
      sql: `INSERT INTO settings (scope, key, value_json) VALUES ('global', ?, ?)
            ON CONFLICT (scope, key) DO UPDATE SET value_json = excluded.value_json`,
      params: [COPIED_FROM, JSON.stringify(sources)],
    },
  ]);
}

function withOwn(cursor: string | null, device: string, own: number): string {
  let parsed: Record<string, unknown> = {};
  try {
    const value: unknown = cursor ? JSON.parse(cursor) : {};
    if (value && typeof value === 'object' && !Array.isArray(value))
      parsed = value as Record<string, unknown>;
  } catch {
    // Unreadable: from the start.
  }
  return JSON.stringify({ ...parsed, [device]: own });
}

/**
 * Saves the library as this device's snapshot. Changes not yet sent are in it
 * as sync left them (still to send), so a start from it sends them still.
 */
export async function saveLibrary(
  db: Database,
  sync: SyncStore,
  files: SyncFiles,
  about: { os: string } = { os: 'unknown' },
): Promise<void> {
  const device = await sync.node();
  // Its own files up to here are in the snapshot already: a start reads on from after them.
  const own = await folderTransport(files, device).lastOwn();
  const snapshot: LibrarySnapshot = { ...(await dumpLibrary(db)), device, own };
  await files.write(snapshotPath(device), JSON.stringify(snapshot));
  const info: DeviceAbout = { v: 1, os: about.os, savedAt: new Date().toISOString() };
  // From the snapshot itself, so it says what the saved library saw.
  const scanned = lastScan(snapshot);
  if (scanned) info.scanned = scanned;
  await files.write(`${device}/${ABOUT_FILE}`, JSON.stringify(info));
}

/** `<device>/about.json`: what a device is, for telling devices apart (cleanup.ts). */
export const ABOUT_FILE = 'about.json';

export interface DeviceAbout {
  v: 1;
  /** As `PlatformInfo.os` gives it: macos, windows, linux, ios, android, web. */
  os: string;
  /** When it last saved its library. */
  savedAt: string;
  /** Its last scan: a new device copies a library whose scan was `complete` (`loadLibrary`). */
  scanned?: LastScan;
}

/** A global setting's JSON in a snapshot, if it has one. */
function settingOf(snapshot: LibrarySnapshot, name: string): string | null {
  const settings = snapshot.tables.settings;
  if (!settings) return null;
  const [scope, key, json] = ['scope', 'key', 'value_json'].map((c) => settings.columns.indexOf(c));
  const row = settings.rows.find((r) => r[scope!] === 'global' && r[key!] === name);
  return typeof row?.[json!] === 'string' ? (row[json!] as string) : null;
}

function lastScan(snapshot: LibrarySnapshot): LastScan | null {
  const text = settingOf(snapshot, LAST_SCAN);
  try {
    const value = text ? (JSON.parse(text) as Partial<LastScan>) : null;
    return value && typeof value.at === 'string' && typeof value.complete === 'boolean'
      ? { at: value.at, complete: value.complete }
      : null;
  } catch {
    return null;
  }
}

/**
 * Copies the covers of the library this one was copied from (`COPIED_FROM`)
 * into this device's folder, those it lacks, then stops reading covers from
 * there, once every one is in. For a folder this device can write; resolves to how many it copied.
 */
export async function copyCovers(db: Database, sync: SyncStore, files: SyncFiles): Promise<number> {
  const sources = await copiedFrom(db);
  if (!sources.length || files.readOnly) return 0;
  const device = await sync.node();
  const have = new Set(await files.listCovers(device));
  let copied = 0;
  let failed = 0;
  for (const from of sources)
    for (const name of await files.listCovers(from)) {
      if (have.has(name)) continue;
      try {
        await files.writeBytes(
          `${device}/covers/${name}`,
          await files.readBytes(`${from}/covers/${name}`),
        );
        have.add(name);
        copied++;
      } catch {
        // Unreadable now (still downloading, say): read from there still, and tried again next start.
        failed++;
      }
    }
  if (!failed)
    await db.execute("DELETE FROM settings WHERE scope = 'global' AND key = ?", [COPIED_FROM]);
  return copied;
}

/** The devices this library's covers are still read from, in order; none once copied (`copyCovers`). */
export async function copiedFrom(db: Database): Promise<string[]> {
  const [row] = await db.select<{ value_json: string }>(
    "SELECT value_json FROM settings WHERE scope = 'global' AND key = ?",
    [COPIED_FROM],
  );
  return copiedFromValue(row?.value_json ?? null);
}

/** `COPIED_FROM`'s devices: a list, or one id as the first version saved it. */
function copiedFromValue(json: string | null): string[] {
  try {
    const value: unknown = json ? JSON.parse(json) : [];
    const list = Array.isArray(value) ? value : [value];
    return list.filter((d): d is string => typeof d === 'string' && /^[0-9a-z]+$/.test(d));
  } catch {
    return [];
  }
}
