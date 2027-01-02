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
  /** Best effort: without a copy, the cover is read from the folder again. */
  const keep = (path: string, bytes: Uint8Array) => void cache?.write(path, bytes).catch(() => {});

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

  return {
    async write(path, bytes) {
      const files = writable();
      if (files) await files.writeBytes(await inFolder(checked(path)), bytes);
      else unsaved.set(checked(path), bytes.slice());
      keep(path, bytes);
    },
    async read(path) {
      const kept = unsaved.get(checked(path));
      if (kept) return kept.slice();
      const cached = await cache?.read(path).catch(() => null);
      if (cached?.byteLength) return cached;
      const bytes = await fromFolder(path);
      keep(path, bytes);
      return bytes;
    },
    async remove(path) {
      unsaved.delete(checked(path));
      await cache?.remove(checked(path)).catch(() => {});
      await writable()?.remove(await inFolder(path));
    },
  };
}
