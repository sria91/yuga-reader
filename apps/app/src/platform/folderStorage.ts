import type { Database } from '@yuga/db';
import { copiedFrom } from '../library/folderLibrary.ts';
import { deviceId } from '../sync/device.ts';
import {
  isValidStoragePath,
  type BookStorage,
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
 */
export function folderStorage(
  source: LibrarySource,
  device: DeviceIdStore,
  db: Database,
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
  return {
    async write(path, bytes) {
      const files = writable();
      if (files) await files.writeBytes(await inFolder(checked(path)), bytes);
      else unsaved.set(checked(path), bytes.slice());
    },
    async read(path) {
      const kept = unsaved.get(checked(path));
      if (kept) return kept.slice();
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
    },
    async remove(path) {
      unsaved.delete(checked(path));
      await writable()?.remove(await inFolder(path));
    },
  };
}
