/**
 * When the library's snapshot is saved to the folder (ADR-0013). Changes sync
 * carries go out in change files within seconds (useSync.ts), and a start
 * replays those written after the snapshot, so the snapshot is saved only:
 * - SAVE_AFTER_MS after a change sync doesn't carry (`onLocalChange`);
 * - with Sync now, after its round (useSync.ts);
 * - once SAVE_AFTER_SYNCED changes have gone out or come in since the last
 *   save, so a start has few files to replay;
 * - when the app goes to the background, if either is waiting.
 * Saves run one at a time; a save that fails is tried again next time.
 */
import type { PlatformAdapter } from '../platform/types.ts';
import { saveLibrary } from './folderLibrary.ts';
import { onLocalChange, type Library } from './library.ts';

export const SAVE_AFTER_MS = 3_000;
export const SAVE_AFTER_SYNCED = 500;

export class LibrarySaver {
  private enabled = false;
  private changed = false;
  private synced = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private saving: Promise<void> = Promise.resolve();
  /** The last save's error, if it failed. */
  error: string | null = null;

  constructor(
    private platform: PlatformAdapter,
    private library: Library,
  ) {
    onLocalChange(platform, () => this.localChange());
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') void this.flush();
      });
  }

  /** Saves from now on: once the library has been loaded from the folder. Off again with false. */
  enable(on = true) {
    this.enabled = on;
    if (!on) clearTimeout(this.timer);
  }

  private localChange() {
    this.changed = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), SAVE_AFTER_MS);
  }

  /** After a sync round: `count` changes went out or came in. */
  noteSynced(count: number) {
    this.synced += count;
    if (this.synced >= SAVE_AFTER_SYNCED) void this.flush();
  }

  /** Saves now if anything is waiting. */
  flush(): Promise<void> {
    if (!this.changed && !this.synced) return this.saving;
    return this.save();
  }

  /** Saves now, after any save under way. */
  save(): Promise<void> {
    clearTimeout(this.timer);
    this.saving = this.saving.then(async () => {
      const files = this.platform.source.syncFiles;
      if (!this.enabled || !files || files.readOnly) return;
      const [changed, synced] = [this.changed, this.synced];
      this.changed = false;
      this.synced = 0;
      try {
        const { os } = await this.platform.info();
        await saveLibrary(this.platform.db, this.library.sync, files, { os });
        this.error = null;
      } catch (e) {
        this.changed ||= changed;
        this.synced += synced;
        this.error = e instanceof Error ? e.message : String(e);
      }
    });
    return this.saving;
  }
}

const savers = new WeakMap<PlatformAdapter, LibrarySaver>();

export function saverFor(platform: PlatformAdapter, library: Library): LibrarySaver {
  let saver = savers.get(platform);
  if (!saver) savers.set(platform, (saver = new LibrarySaver(platform, library)));
  return saver;
}
