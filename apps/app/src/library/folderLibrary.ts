/**
 * The library lives in the library folder (ADR-0013): this device's snapshot
 * in `.yuga-sync/<device>/library.json`, and every device's changes in their
 * change files beside it (ADR-0012). The app keeps none of it: each start
 * loads the snapshot into an empty in-memory database and catches up on the
 * change files written since, this device's own included.
 */
import { migrate, type Database } from '@yuga/db';
import type { SyncFiles } from '../platform/types.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import type { SyncStore } from '../sync/store.ts';
import { dumpLibrary, LIBRARY_FILE, restoreLibrary, type LibrarySnapshot } from './snapshot.ts';

export interface LoadedLibrary {
  /** Whether this device had saved a library in the folder before. */
  found: boolean;
  /** Changes read from change files written after the snapshot. */
  caughtUp: number;
}

const snapshotPath = (device: string) => `${device}/${LIBRARY_FILE}`;

/**
 * Fills an empty database with this device's library from the folder: its
 * snapshot, then every change file after it. Without a snapshot (a new
 * device, or one that never saved), it starts from the change files alone.
 */
export async function loadLibrary(
  db: Database,
  sync: SyncStore,
  files: SyncFiles,
): Promise<LoadedLibrary> {
  const device = await sync.node();
  const path = snapshotPath(device);
  const list = await files.list();
  const listed = list.some((f) => f.path === path);
  let snapshot: LibrarySnapshot | null = null;
  if (listed) {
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
  else await migrate(db);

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
  return { found: snapshot !== null, caughtUp };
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
}
