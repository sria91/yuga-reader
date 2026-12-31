import { syncPath, type SyncFiles } from '../platform/types.ts';

/**
 * A library folder's `.yuga-sync` as a cloud service keeps it on several
 * devices: each device has its own copy, and the service brings the copies up
 * to date when `deliver` says, file by file, in whatever order it picks.
 * Writes and removals reach the cloud at once.
 */
type Contents = string | Uint8Array;
const sizeOf = (c: Contents) => (typeof c === 'string' ? c.length : c.byteLength);
const asText = (c: Contents) => (typeof c === 'string' ? c : new TextDecoder().decode(c));
const asBytes = (c: Contents) => (typeof c === 'string' ? new TextEncoder().encode(c) : c);

export function memoryCloudFolder() {
  const cloud = new Map<string, Contents>();
  const copies: Map<string, Contents>[] = [];
  return {
    cloud,
    /** A new device's copy of the folder. */
    device(): SyncFiles & { copy: Map<string, Contents> } {
      const copy = new Map<string, Contents>();
      copies.push(copy);
      const get = (path: string) => {
        syncPath(path);
        const contents = copy.get(path);
        if (contents === undefined) throw new Error(`No sync file ${path}`);
        return contents;
      };
      const put = (path: string, contents: Contents) => {
        syncPath(path);
        copy.set(path, contents);
        cloud.set(path, contents);
      };
      return {
        copy,
        // As on every platform: covers are read by name, not listed.
        list: async () =>
          [...copy]
            .filter(([path]) => path.split('/').length <= 2)
            .map(([path, contents]) => ({ path, size: sizeOf(contents) })),
        read: async (path) => asText(get(path)),
        readBytes: async (path) => asBytes(get(path)).slice(),
        write: async (path, text) => put(path, text),
        writeBytes: async (path, bytes) => put(path, bytes.slice()),
        async remove(path) {
          syncPath(path);
          copy.delete(path);
          cloud.delete(path);
        },
        async listCovers(device) {
          syncPath(`${device}/library.json`);
          return [...copy.keys()]
            .filter((path) => path.startsWith(`${device}/covers/`))
            .map((path) => path.split('/')[2]!)
            .sort();
        },
        async removeDevice(device) {
          syncPath(`${device}/library.json`);
          for (const path of [...copy.keys()])
            if (path.startsWith(`${device}/`)) {
              copy.delete(path);
              cloud.delete(path);
            }
        },
      };
    },
    /** Brings every copy up to date with the cloud: only the files `arrives` picks, if given. */
    deliver(arrives: (path: string) => boolean = () => true) {
      for (const copy of copies) {
        for (const [path, text] of cloud)
          if (copy.get(path) !== text && arrives(path)) copy.set(path, text);
        for (const path of [...copy.keys()])
          if (!cloud.has(path) && arrives(path)) copy.delete(path);
      }
    },
  };
}
