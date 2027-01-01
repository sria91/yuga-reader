/**
 * Sync through the library folder (ADR-0012): the folder is already kept the
 * same on every device by OneDrive, Dropbox, Google Drive or iCloud Drive, so
 * devices swap their changes as files in its `.yuga-sync` folder.
 *
 * Each device writes only in its own folder, `<device>/`, so no two devices
 * ever write the same file and cloud services never make conflicted copies.
 * Files are numbered: `<from>-<to>.json` holds the device's changes numbered
 * `from` to `to`. A push writes the next number (`from` = `to`); compacting
 * writes everything the device still stands by as one file from 1, and
 * removes the files it replaces.
 *
 * A device reads the others' files in order, and only on through files that
 * follow on from where it is: cloud services can deliver file 5 before
 * file 4, and then it waits for 4. The cursor is how far it has read each
 * device.
 */
import type { SyncFiles } from '../platform/types.ts';
import type { SyncOp, SyncTransport } from './protocol.ts';

/** Above this many files of its own, a device compacts them into one. */
export const COMPACT_AT = 200;
/** Files read in one pull. */
const FILES_PER_PULL = 16;

interface SyncFileName {
  device: string;
  from: number;
  to: number;
  path: string;
}

const pad = (n: number) => String(n).padStart(8, '0');
const nameOf = (device: string, from: number, to: number) =>
  `${device}/${pad(from)}-${pad(to)}.json`;

function parseName(path: string): SyncFileName | null {
  const match = /^([0-9a-z]+)\/(\d{8})-(\d{8})\.json$/.exec(path);
  if (!match) return null;
  const from = Number(match[2]);
  const to = Number(match[3]);
  return from >= 1 && from <= to ? { device: match[1]!, from, to, path } : null;
}

interface SyncFileBody {
  v: 1;
  device: string;
  ops: SyncOp[];
}

type Cursor = Record<string, number>;

function parseCursor(text: string | null): Cursor {
  try {
    const value: unknown = text ? JSON.parse(text) : {};
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
    return Object.fromEntries(
      Object.entries(value).filter(([, n]) => Number.isInteger(n) && (n as number) >= 0),
    ) as Cursor;
  } catch {
    return {};
  }
}

export interface FolderTransport extends SyncTransport {
  /**
   * Rewrites this device's files as one when there are many (or more than
   * one, with `now`); `authored` gives what to keep.
   */
  compact(authored: () => Promise<SyncOp[]>, now?: boolean): Promise<void>;
  /** The number of this device's last change file; 0 before its first. */
  lastOwn(): Promise<number>;
}

/**
 * `device` is this device's sync id (`SyncStore.node`). `includeSelf` pulls
 * this device's own files too, as a start does to catch up on changes sent
 * after its library was last saved. `listed`: the folder's files, listed just
 * now, for the first call to use instead of listing again (on a cloud drive,
 * each listing can take seconds).
 */
export function folderTransport(
  files: SyncFiles,
  device: string,
  {
    compactAt = COMPACT_AT,
    includeSelf = false,
    listed,
  }: {
    compactAt?: number | undefined;
    includeSelf?: boolean | undefined;
    listed?: { path: string }[] | undefined;
  } = {},
): FolderTransport {
  let fresh = listed;
  async function listing() {
    const list = fresh ?? (await files.list());
    fresh = undefined;
    const names = list.flatMap((f) => parseName(f.path) ?? []);
    const byDevice = new Map<string, SyncFileName[]>();
    for (const n of names) byDevice.set(n.device, [...(byDevice.get(n.device) ?? []), n]);
    for (const list of byDevice.values()) list.sort((a, b) => a.to - b.to || a.from - b.from);
    return byDevice;
  }

  const lastOf = (list: SyncFileName[] | undefined) => list?.at(-1)?.to ?? 0;

  async function write(from: number, to: number, ops: SyncOp[]) {
    const body: SyncFileBody = { v: 1, device, ops };
    await files.write(nameOf(device, from, to), JSON.stringify(body));
  }

  return {
    async push(ops) {
      if (!ops.length) return;
      const next = lastOf((await listing()).get(device)) + 1;
      await write(next, next, ops);
    },

    async pull(cursorText) {
      const cursor = parseCursor(cursorText);
      const byDevice = await listing();
      const ops: SyncOp[] = [];
      let read = 0;
      let more = false;
      for (const [other, list] of byDevice) {
        if (other === device && !includeSelf) continue;
        let at = cursor[other] ?? 0;
        // The device's files start again lower (its folder was deleted): read them all.
        if (lastOf(list) < at) at = 0;
        for (const file of list) {
          if (file.to <= at) continue;
          if (file.from > at + 1) break; // A file before it hasn't arrived yet.
          if (read >= FILES_PER_PULL) {
            more = true;
            break;
          }
          let body: SyncFileBody;
          try {
            body = JSON.parse(await files.read(file.path)) as SyncFileBody;
          } catch {
            // Still arriving, or compacted away meanwhile: next time.
            break;
          }
          if (Array.isArray(body?.ops)) ops.push(...body.ops);
          at = file.to;
          read++;
        }
        cursor[other] = at;
      }
      return { ops, cursor: JSON.stringify(cursor), more };
    },

    lastOwn: async () => lastOf((await listing()).get(device)),

    async compact(authored, now = false) {
      const own = (await listing()).get(device) ?? [];
      if (own.length <= (now ? 1 : compactAt)) return;
      const to = lastOf(own) + 1;
      // Written before the old files go, so a reader always finds one or the other.
      await write(1, to, await authored());
      for (const file of own) await files.remove(file.path);
    },
  };
}
