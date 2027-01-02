/**
 * Opening the library at start (ADR-0013): nothing of it is kept in the app,
 * so the database starts empty, in memory, and is filled from the library
 * folder. A library an older Yuga kept in the app is moved into the folder
 * first, once, then deleted.
 */
import { migrate } from '@yuga/db';
import type { PlatformAdapter } from '../platform/types.ts';
import { syncOnce } from '../sync/engine.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import { copiedFrom, copyCovers, loadLibrary, saveLibrary } from './folderLibrary.ts';
import { createLibrary, localChanged, type Library } from './library.ts';
import { drawPdfCoversLater } from './pdfCovers.ts';
import { dumpLibrary, LIBRARY_FILE, type LibrarySnapshot } from './snapshot.ts';

export type Opened =
  /**
   * The library is open. `readOnly`: changes can't be saved to the folder.
   * `unplaced`: it has books not yet found in the folder on this device (a
   * library copied from another device's, not scanned here yet): scan.
   */
  | { status: 'ready'; readOnly: boolean; unplaced?: true }
  /** The folder must be allowed again, from a click (`source.reconnect`). */
  | { status: 'needs-access' };

/** What opening is doing, for the "Opening your library…" screen. */
export type OpeningProgress = { step: 'opening' } | { step: 'moving'; done: number; total: number };

let opening: Promise<unknown> = Promise.resolve();

/** Resolves once no opening is under way: sync waits for it, so it never writes mid-load. */
export const openingDone = () => opening.then(() => undefined);

/** Opens the library afresh: call at start, and again to open another folder's. */
export function openLibrary(
  platform: PlatformAdapter,
  onProgress: (progress: OpeningProgress) => void = () => {},
): Promise<Opened> {
  const run = opening.catch(() => undefined).then(() => open(platform, onProgress));
  opening = run;
  return run;
}

async function open(
  platform: PlatformAdapter,
  onProgress: (progress: OpeningProgress) => void,
): Promise<Opened> {
  onProgress({ step: 'opening' });
  const { db, source } = platform;
  const library = createLibrary(platform);
  let { legacy } = await platform.openDatabase();
  const access = await source.access().catch(() => 'none' as const);
  const files = access === 'granted' ? source.syncFiles : undefined;

  if (legacy) {
    await migrate(db);
    // Kept as it is until it can go into the folder: on a folder this can't write, it stays.
    if (!files || files.readOnly) {
      return access === 'prompt'
        ? { status: 'needs-access' }
        : { status: 'ready', readOnly: false };
    }
    await moveLegacy(platform, library, (done, total) =>
      onProgress({ step: 'moving', done, total }),
    );
    onProgress({ step: 'opening' });
    ({ legacy } = await platform.openDatabase());
    if (legacy)
      throw new Error('The library kept in the app could not be removed after moving it.');
  }

  if (access === 'prompt') return { status: 'needs-access' };
  if (!files) {
    // No folder yet (or one this browser can't read sync files from): an empty library.
    await migrate(db);
    return { status: 'ready', readOnly: access === 'granted' };
  }
  const loaded = await loadLibrary(db, library.sync, files, {
    refsArePaths: !!source.refsArePaths,
  });
  // Started from another device's library: saved as this one's.
  if (loaded.copiedFrom) localChanged(platform);
  // Its covers copied over, this time or, if that stopped, the next.
  if (!files.readOnly && (await copiedFrom(db)).length)
    covers = copyCoversLater(platform, library, files);
  // PDFs whose covers weren't drawn yet (or were by another device, and lost).
  if (!files.readOnly) void drawPdfCoversLater(platform, library);
  const [unplaced] = await db.select(
    'SELECT 1 FROM books WHERE file_ref IS NULL AND missing_at IS NULL AND deleted_at IS NULL LIMIT 1',
  );
  return { status: 'ready', readOnly: !!files.readOnly, ...(unplaced && { unplaced: true }) };
}

let covers: Promise<void> = Promise.resolve();

/** Resolves once covers being copied from the library this one was copied from are in (tests). */
export const coversCopied = () => covers;

/** Copies them in the background: they are read from the other device's folder till then. */
async function copyCoversLater(
  platform: PlatformAdapter,
  library: Library,
  files: NonNullable<PlatformAdapter['source']['syncFiles']>,
): Promise<void> {
  await Promise.resolve();
  try {
    await copyCovers(platform.db, library.sync, files);
    localChanged(platform);
  } catch {
    // Tried again at the next start: the setting saying where from stays.
  }
}

/**
 * Moves a library an older Yuga kept in the app into the folder: sends its
 * changes, copies its covers, saves its snapshot, checks the snapshot reads
 * back whole, and only then deletes it. If anything fails, nothing is
 * deleted, and the next start tries again.
 */
export async function moveLegacy(
  platform: PlatformAdapter,
  library: Library,
  onProgress: (done: number, total: number) => void = () => {},
): Promise<void> {
  const files = platform.source.syncFiles;
  if (!files || files.readOnly) throw new Error('The library folder can’t be written.');
  const device = await library.sync.node();
  await syncOnce(library.sync, folderTransport(files, device));

  const covers = (
    await platform.db.select<{ cover_path: string }>(
      'SELECT cover_path FROM books WHERE cover_path IS NOT NULL',
    )
  ).map((r) => r.cover_path);
  let done = 0;
  onProgress(done, covers.length);
  for (const path of covers) {
    let bytes: Uint8Array | null = null;
    try {
      bytes = await platform.readLegacyCover(path);
    } catch {
      // Lost already: the book shows without one, as it did.
    }
    if (bytes) await platform.storage.write(path, bytes);
    onProgress(++done, covers.length);
  }

  await saveLibrary(platform.db, library.sync, files, { os: (await platform.info()).os });
  const saved = JSON.parse(await files.read(`${device}/${LIBRARY_FILE}`)) as LibrarySnapshot;
  const { tables } = await dumpLibrary(platform.db);
  for (const [name, table] of Object.entries(tables))
    if (saved.tables?.[name]?.rows.length !== table.rows.length)
      throw new Error(`The library saved in the folder is missing rows of ${name}.`);
  await platform.dropLegacy();
}
