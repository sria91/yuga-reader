/**
 * When the app syncs (ADR-0012), through the library folder's `.yuga-sync`:
 * on start; soon after another device's files arrive (where the folder is
 * watched); within seconds of a change of this device's, as the change files
 * are where it is kept (ADR-0013);
 * when the app goes to the background, so changes leave before it may be
 * closed; and when it comes back. A round is cheap when nothing has changed.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { Library } from '../library/library.ts';
import { useLibrary } from '../library/useLibrary.ts';
import { usePlatform } from '../platform/PlatformContext.tsx';
import type { PlatformAdapter } from '../platform/types.ts';
import { openingDone } from '../library/open.ts';
import { saverFor } from '../library/saver.ts';
import { syncOnce, type SyncResult } from './engine.ts';
import { folderTransport } from './folderTransport.ts';

export type SyncState =
  /** The platform can't write the library folder, or there is none. */
  | { status: 'off' }
  | { status: 'syncing'; lastSynced: number | null }
  | { status: 'idle'; lastSynced: number | null; error?: string };

/** How often to look for changes to send. */
export const SYNC_EVERY_MS = 5_000;
/**
 * And this often regardless, for other devices' changes where the folder
 * can't be watched (iOS, Android, most browsers), or a file a cloud drive was
 * still bringing down last time.
 */
export const SYNC_LOOK_EVERY_MS = 5 * 60_000;
/** How long to let another device's files settle before reading them. */
export const SYNC_QUIET_MS = 1_000;

/** Sync state lives outside React, one per platform, like the scan's. */
export class Syncer {
  state: SyncState = { status: 'off' };
  private started = false;
  private running: Promise<SyncResult | null> | null = null;
  private again = false;
  /** Sync now asked for: save the library too once the round is done. */
  private saveAfter = false;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();

  constructor(
    private platform: PlatformAdapter,
    private library: Library,
    /** Told after a round that brought in other devices' changes. */
    private onReceived: () => void,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(state: SyncState) {
    this.state = state;
    for (const l of this.listeners) l();
  }

  private get lastSynced() {
    return this.state.status === 'off' ? null : this.state.lastSynced;
  }

  /** One round; a call while one runs asks for another after it. */
  sync(): Promise<SyncResult | null> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.round().finally(() => {
      this.running = null;
      if (this.again) {
        this.again = false;
        void this.sync();
      }
    });
    return this.running;
  }

  private async round(): Promise<SyncResult | null> {
    const { source } = this.platform;
    // Never while the library is being loaded into a fresh database.
    await openingDone();
    const files = source.syncFiles;
    if (!files || files.readOnly || (await source.access().catch(() => 'none')) !== 'granted') {
      this.set({ status: 'off' });
      return null;
    }
    this.set({ status: 'syncing', lastSynced: this.lastSynced });
    try {
      const transport = folderTransport(files, await this.library.sync.node());
      const result = await syncOnce(this.library.sync, transport);
      const saver = saverFor(this.platform, this.library);
      saver.noteSynced(result.sent + result.received);
      if (this.saveAfter) {
        this.saveAfter = false;
        await saver.save();
        if (saver.error) throw new Error(saver.error);
      }
      this.set({ status: 'idle', lastSynced: Date.now() });
      if (result.received) this.onReceived();
      return result;
    } catch (e) {
      this.set({
        status: 'idle',
        lastSynced: this.lastSynced,
        error: e instanceof Error ? e.message : String(e),
      });
      return null;
    }
  }

  /** Syncs, then saves the library to the folder: everything is in the folder after. */
  syncNow(): Promise<SyncResult | null> {
    this.saveAfter = true;
    return this.sync();
  }

  /** Another device's files may have arrived: sync once they settle. */
  nudge = () => {
    clearTimeout(this.quiet);
    this.quiet = setTimeout(() => void this.sync(), SYNC_QUIET_MS);
  };

  /** Syncs now, and from then on as the module comment says. Later calls do nothing. */
  start() {
    if (this.started) return;
    this.started = true;
    void this.sync();
    let quiet = 0;
    setInterval(() => {
      const look = (quiet += SYNC_EVERY_MS) >= SYNC_LOOK_EVERY_MS;
      void this.library.sync.hasChanges().then((changed) => {
        if (!changed && !look) return;
        quiet = 0;
        void this.sync();
      });
    }, SYNC_EVERY_MS);
    if (typeof document !== 'undefined')
      document.addEventListener('visibilitychange', () => void this.sync());
  }
}

const syncers = new WeakMap<PlatformAdapter, Syncer>();

/** The platform's syncer: made by the first call, which says what to tell of changes received. */
export function syncerFor(platform: PlatformAdapter, library: Library, onReceived: () => void) {
  let syncer = syncers.get(platform);
  if (!syncer) syncers.set(platform, (syncer = new Syncer(platform, library, onReceived)));
  return syncer;
}

/** Sync's state, and syncing now; starts syncing once the folder can be read. */
export function useSync(folderReady: boolean) {
  const platform = usePlatform();
  const library = useLibrary();
  const queryClient = useQueryClient();
  // Other devices' changes can touch any screen's data.
  const syncer = syncerFor(platform, library, () => void queryClient.invalidateQueries());
  const state = useSyncExternalStore(syncer.subscribe, () => syncer.state);
  useEffect(() => {
    if (folderReady) syncer.start();
  }, [folderReady, syncer]);
  return {
    state,
    available: !!platform.source.syncFiles && !platform.source.syncFiles.readOnly,
    syncNow: useCallback(() => syncer.syncNow(), [syncer]),
    /** For the folder watcher: another device's files may have arrived. */
    nudge: syncer.nudge,
  };
}
