/**
 * Tidying the library folder's `.yuga-sync` (ADR-0013): each device's folder
 * holds its change files, its library and its covers.
 *
 * - This device's folder: books no longer in the library folder are dropped
 *   from its library (`forgetMissingBooks`), its change files become one, and
 *   covers no book of its library uses any more go.
 * - A device no longer used can be forgotten: its folder goes. Its changes
 *   that still stand are first written into this device's files, which carry
 *   them from then on, so no device misses them. Only once every one of its
 *   files has been read here, so none is lost.
 */
import type { PlatformAdapter, SyncFiles } from '../platform/types.ts';
import { syncOnce } from '../sync/engine.ts';
import { folderTransport } from '../sync/folderTransport.ts';
import { ABOUT_FILE, saveLibrary, type DeviceAbout } from './folderLibrary.ts';
import type { Library } from './library.ts';

export interface SyncDevice {
  id: string;
  /** This device. */
  self: boolean;
  /** What it is (`PlatformInfo.os`), and when it last saved its library; null if it never said. */
  os: string | null;
  savedAt: string | null;
  /** Its change files, and the bytes of those and its library (covers aren't counted). */
  changeFiles: number;
  bytes: number;
}

const CHANGE_FILE = /^(\d{8})-(\d{8})\.json$/;

function writable(platform: PlatformAdapter): SyncFiles {
  const files = platform.source.syncFiles;
  if (!files || files.readOnly) throw new Error('The library folder can’t be changed here.');
  return files;
}

/** Every device with a folder in `.yuga-sync`, this one first, then the most recently saved. */
export async function listSyncDevices(
  platform: PlatformAdapter,
  library: Library,
): Promise<SyncDevice[]> {
  const files = platform.source.syncFiles;
  if (!files) return [];
  const self = await library.sync.node();
  const devices = new Map<string, SyncDevice>();
  for (const { path, size } of await files.list()) {
    const [id, name] = path.split('/');
    if (!id || !name) continue;
    let device = devices.get(id);
    if (!device) {
      device = { id, self: id === self, os: null, savedAt: null, changeFiles: 0, bytes: 0 };
      devices.set(id, device);
    }
    device.bytes += size;
    if (CHANGE_FILE.test(name)) device.changeFiles++;
    if (name === ABOUT_FILE) {
      try {
        const about = JSON.parse(await files.read(path)) as Partial<DeviceAbout>;
        device.os = typeof about.os === 'string' ? about.os : null;
        device.savedAt = typeof about.savedAt === 'string' ? about.savedAt : null;
      } catch {
        // Still arriving: shown without.
      }
    }
  }
  return [...devices.values()].sort(
    (a, b) => Number(b.self) - Number(a.self) || (b.savedAt ?? '').localeCompare(a.savedAt ?? ''),
  );
}

export interface TidyResult {
  /** Books no longer in the folder, dropped from the library. */
  booksForgotten: number;
  /** Change files before and after. */
  changeFiles: { before: number; after: number };
  /** Covers removed that no book uses. */
  coversRemoved: number;
}

/** Tidies this device's folder: no books that are gone, one change file, no unused covers. */
export async function tidyThisDevice(
  platform: PlatformAdapter,
  library: Library,
): Promise<TidyResult> {
  const files = writable(platform);
  const device = await library.sync.node();
  const transport = folderTransport(files, device);
  // Sent first: what compacting keeps is what has been sent.
  await syncOnce(library.sync, transport);
  const count = async () =>
    (await files.list()).filter(
      (f) => f.path.startsWith(`${device}/`) && CHANGE_FILE.test(f.path.split('/')[1]!),
    ).length;
  const before = await count();
  // What sync knows of them stays (sync_fields), so compacting still keeps it for other devices.
  const booksForgotten = await library.forgetMissingBooks();
  await transport.compact(() => library.sync.authored(), true);

  const used = new Set(
    (
      await platform.db.select<{ cover_path: string }>(
        'SELECT cover_path FROM books WHERE cover_path IS NOT NULL',
      )
    ).map((r) => r.cover_path),
  );
  let coversRemoved = 0;
  for (const name of await files.listCovers(device)) {
    if (used.has(`covers/${name}`)) continue;
    await files.remove(`${device}/covers/${name}`);
    await platform.storage.forget?.(`covers/${name}`);
    coversRemoved++;
  }
  // Saved now: the library changed, and the snapshot is where it lives.
  await saveLibrary(platform.db, library.sync, files, { os: (await platform.info()).os });
  return { booksForgotten, changeFiles: { before, after: await count() }, coversRemoved };
}

/** Thrown when a device's files haven't all arrived yet, so forgetting it could lose some. */
export class StillArrivingError extends Error {
  constructor() {
    super(
      'Some of that device’s changes haven’t arrived here yet. Let the cloud drive finish, then try again.',
    );
    this.name = 'StillArrivingError';
  }
}

/** Forgets another device: carries its standing changes in this device's files, then removes its folder. */
export async function forgetDevice(
  platform: PlatformAdapter,
  library: Library,
  id: string,
): Promise<{ carried: number }> {
  const files = writable(platform);
  const self = await library.sync.node();
  if (id === self) throw new Error('This device can’t forget itself.');
  const transport = folderTransport(files, self);
  // Read all it has, then check nothing of it is still to come.
  await syncOnce(library.sync, transport);
  const cursor = JSON.parse((await library.sync.cursor()) ?? '{}') as Record<string, number>;
  const last = Math.max(
    0,
    ...(await files.list()).flatMap((f) => {
      const [device, name] = f.path.split('/');
      const match = device === id && name ? CHANGE_FILE.exec(name) : null;
      return match ? [Number(match[2])] : [];
    }),
  );
  if ((cursor[id] ?? 0) < last) throw new StillArrivingError();

  const standing = await library.sync.standingOf(id);
  await library.sync.adopt(id);
  if (standing.length) await transport.push(standing);
  await files.removeDevice(id);
  // Saved now: the snapshot is where this device remembers it carries the other's changes.
  await saveLibrary(platform.db, library.sync, files, { os: (await platform.info()).os });
  return { carried: standing.length };
}

/** Names a device for people: its system, or that it never said. */
export function deviceLabel(device: Pick<SyncDevice, 'os' | 'self'>): string {
  const names: Record<string, string> = {
    macos: 'Mac',
    windows: 'Windows PC',
    linux: 'Linux PC',
    ios: 'iPhone or iPad',
    android: 'Android device',
    web: 'Web browser',
  };
  const name = (device.os && names[device.os]) || 'Unknown device';
  return device.self ? `${name} (this device)` : name;
}
