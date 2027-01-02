import type { Database } from '@yuga/db';
import { copiedFrom } from '../library/folderLibrary.ts';
import { deviceId } from '../sync/device.ts';
import {
  isValidStoragePath,
  type BookStorage,
  type CoverCache,
  type DeviceIdStore,
  type LibrarySource,
} from './types.ts';

/**
 * Cover thumbnails in the library folder (ADR-0013): `covers/<file>` is
 * `.yuga-sync/<device>/covers/<file>`, beside this device's library. Where
 * the folder can't be written (read-only `syncFiles`, or none), new covers
 * are kept in memory for as long as the app runs.
 *
 * A library copied from another device's reads its covers from that
 * device's folder first (this device's own has none or few yet), until they
 * are copied over (`copyCovers`).
 *
 * With a `cache`, a cover read or written once is read from the device after:
 * on a cloud drive, reading it from the folder is a download each time.
 */
export function folderStorage(
  source: LibrarySource,
  device: DeviceIdStore,
  db: Database,
  cache: CoverCache | null = null,
): BookStorage {
  const unsaved = new Map<string, Uint8Array>();
  const checked = (path: string) => {
    if (!isValidStoragePath(path)) throw new Error(`Invalid storage path \`${path}\``);
    return path;
  };
  const inFolder = async (path: string) => `${await deviceId(device, db)}/${path}`;
  const writable = () => {
    const files = source.syncFiles;
    return files && !files.readOnly ? files : null;
  };
  // The cache's work for each path, in order; and each path's changes, so that a read from the
  // folder that a write or remove overtook doesn't put back what they replaced.
  const queued = new Map<string, Promise<void>>();
  const changes = new Map<string, number>();
  const inTurn = (path: string, work: (cache: CoverCache) => Promise<void>) => {
    if (!cache) return Promise.resolve();
    const done = (queued.get(path) ?? Promise.resolve()).then(() => work(cache)).catch(() => {});
    queued.set(path, done);
    void done.then(() => queued.get(path) === done && queued.delete(path));
    return done;
  };
  const changed = (path: string) => {
    const n = (changes.get(path) ?? 0) + 1;
    changes.set(path, n);
    return n;
  };
  /**
   * Best effort: without a copy, the cover is read from the folder again. A copy that can't be
   * updated is dropped, so the folder's is read instead. Kept only if `path` hasn't changed
   * since `seen`.
   */
  const keep = (path: string, bytes: Uint8Array, seen = changes.get(path) ?? 0) =>
    inTurn(path, async (cache) => {
      if ((changes.get(path) ?? 0) !== seen) return;
      await cache.write(path, bytes).catch(() => cache.remove(path));
    });

  async function fromFolder(path: string): Promise<Uint8Array> {
    const files = source.syncFiles;
    if (!files) throw new Error(`No file ${path}`);
    // Copied from another device's library: most covers are still only in its folder.
    for (const from of await copiedFrom(db))
      try {
        return await files.readBytes(`${from}/${path}`);
      } catch {
        // Not there (yet): the next, then this device's own.
      }
    return files.readBytes(await inFolder(path));
  }

  async function forget(path: string) {
    unsaved.delete(checked(path));
    changed(path);
    await inTurn(path, (cache) => cache.remove(path));
  }

  return {
    async write(path, bytes) {
      const files = writable();
      if (files) await files.writeBytes(await inFolder(checked(path)), bytes);
      else unsaved.set(checked(path), bytes.slice());
      await keep(path, bytes, changed(path));
    },
    async read(path) {
      const kept = unsaved.get(checked(path));
      if (kept) return kept.slice();
      await queued.get(path);
      const seen = changes.get(path) ?? 0;
      const cached = await cache?.read(path).catch(() => null);
      if (cached?.byteLength) return cached;
      const bytes = await fromFolder(path);
      void keep(path, bytes, seen);
      return bytes;
    },
    async remove(path) {
      // From the folder first: a read that starts after `forget` then finds nothing to keep.
      await writable()?.remove(await inFolder(checked(path)));
      await forget(path);
    },
    forget,
  };
}
