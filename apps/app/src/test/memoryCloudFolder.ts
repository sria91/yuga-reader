import type { SyncFiles } from '../platform/types.ts';

/**
 * A library folder's `.yuga-sync` as a cloud service keeps it on several
 * devices: each device has its own copy, and the service brings the copies up
 * to date when `deliver` says, file by file, in whatever order it picks.
 * Writes and removals reach the cloud at once.
 */
export function memoryCloudFolder() {
  const cloud = new Map<string, string>();
  const copies: Map<string, string>[] = [];
  return {
    cloud,
    /** A new device's copy of the folder. */
    device(): SyncFiles & { copy: Map<string, string> } {
      const copy = new Map<string, string>();
      copies.push(copy);
      return {
        copy,
        list: async () => [...copy].map(([path, text]) => ({ path, size: text.length })),
        async read(path) {
          const text = copy.get(path);
          if (text === undefined) throw new Error(`No sync file ${path}`);
          return text;
        },
        async write(path, text) {
          copy.set(path, text);
          cloud.set(path, text);
        },
        async remove(path) {
          copy.delete(path);
          cloud.delete(path);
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
