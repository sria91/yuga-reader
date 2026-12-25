import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { usePlatform } from '../platform/PlatformContext.tsx';
import type { FolderAccess, LibraryFolder, PlatformAdapter } from '../platform/types.ts';
import type { Library, ScanProgress, ScanSummary } from './library.ts';
import { useLibrary } from './useLibrary.ts';

export type ScanState =
  | { status: 'idle' }
  | { status: 'scanning'; progress: ScanProgress | null }
  | { status: 'done'; summary: ScanSummary }
  | { status: 'failed'; error: string };

/**
 * Scan state lives outside React, one per platform: a scan carries on while a
 * book is open, and the library shows it again on return.
 */
class Scanner {
  state: ScanState = { status: 'idle' };
  /** Whether this app session has scanned yet (the scan on start). */
  started = false;
  /** A change came in while scanning: scan again once this one is done. */
  private again = false;
  private watching = false;
  private controller: AbortController | null = null;
  /**
   * Stopped by hand: no rescans on folder changes until the next scan asked for
   * by hand. A folder syncing from the cloud changes all the time, and the
   * stopped scan's own reads can change it.
   */
  private paused = false;
  private quiet: ReturnType<typeof setTimeout> | undefined;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private set(state: ScanState) {
    this.state = state;
    for (const l of this.listeners) l();
  }

  async run(library: Library, onBooksChanged: () => void): Promise<void> {
    if (this.state.status === 'scanning') return;
    this.started = true;
    this.paused = false;
    this.again = false;
    const controller = (this.controller = new AbortController());
    this.set({ status: 'scanning', progress: null });
    let refreshedAt = Date.now();
    try {
      const summary = await library.scan((progress) => {
        this.set({ status: 'scanning', progress });
        // A first scan of a big folder takes a while: show books as they arrive,
        // but not so often that re-listing thousands of books slows the scan.
        if (progress.phase === 'reading' && Date.now() - refreshedAt >= REFRESH_MS) {
          refreshedAt = Date.now();
          onBooksChanged();
        }
      }, controller.signal);
      this.set({ status: 'done', summary });
    } catch (e) {
      this.set({ status: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.controller = null;
      onBooksChanged();
    }
    if (this.again && !controller.signal.aborted) await this.run(library, onBooksChanged);
  }

  /**
   * Stops the running scan, keeping what it found. Changes to the folder are
   * then left until the next scan by hand (Rescan, or choosing a folder).
   */
  stop() {
    this.again = false;
    this.paused = true;
    clearTimeout(this.quiet);
    this.controller?.abort();
  }

  /**
   * Rescans when the folder changes, for the rest of the session: as changes
   * happen where the platform can watch the folder, otherwise each time the
   * app comes back to the foreground. Starts once; later calls do nothing.
   */
  watch(platform: PlatformAdapter, rescan: () => Promise<void>, onSync?: () => void) {
    if (this.watching) return;
    this.watching = true;
    const { source } = platform;
    // Only a folder the app can read right now: never prompt or fail on its own.
    const scanIfReadable = async () => {
      if (this.paused) return;
      if ((await source.access().catch(() => 'none')) !== 'granted') return;
      if (this.state.status === 'scanning') this.again = true;
      else await rescan();
    };
    const changed = () => {
      // Copying a folder of books in is many changes: wait until it settles.
      clearTimeout(this.quiet);
      this.quiet = setTimeout(() => void scanIfReadable(), QUIET_MS);
    };
    void source
      .watch(changed, onSync)
      .catch(() => false)
      .then((watched) => {
        // A snapshot of picked files (some browsers) never changes: nothing to rescan.
        if (watched || !source.remembersAccess || typeof document === 'undefined') return;
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && this.started) void scanIfReadable();
        });
      });
  }
}

/** How long the folder must stay unchanged before a rescan. */
export const QUIET_MS = 1500;

/** How often a running scan refreshes the library grid. */
const REFRESH_MS = 2000;

const scanners = new WeakMap<PlatformAdapter, Scanner>();
function scannerFor(platform: PlatformAdapter): Scanner {
  let scanner = scanners.get(platform);
  if (!scanner) scanners.set(platform, (scanner = new Scanner()));
  return scanner;
}

export interface FolderState {
  folder: LibraryFolder | null;
  access: FolderAccess;
}

/** The library folder, the scan, and the actions on them. */
export function useLibraryFolder() {
  const platform = usePlatform();
  const library = useLibrary();
  const queryClient = useQueryClient();
  const scanner = scannerFor(platform);
  const scan = useSyncExternalStore(scanner.subscribe, () => scanner.state);

  const folderQuery = useQuery({
    queryKey: ['library-folder'],
    queryFn: async (): Promise<FolderState> => {
      const [folder, access] = await Promise.all([
        platform.source.folder(),
        platform.source.access(),
      ]);
      return { folder, access };
    },
  });

  const rescan = useCallback(
    () => scanner.run(library, () => void queryClient.invalidateQueries({ queryKey: ['books'] })),
    [scanner, library, queryClient],
  );

  /** Asks for a folder; scans it if one was chosen. Resolves to whether one was. */
  const chooseFolder = useCallback(async () => {
    const folder = await platform.source.pick();
    await queryClient.invalidateQueries({ queryKey: ['library-folder'] });
    if (folder) await rescan();
    return folder !== null;
  }, [platform, queryClient, rescan]);

  const reconnect = useCallback(async () => {
    const ok = await platform.source.reconnect();
    await queryClient.invalidateQueries({ queryKey: ['library-folder'] });
    if (ok) await rescan();
    return ok;
  }, [platform, queryClient, rescan]);

  /**
   * The scan on app start, once per session once access is granted, and the
   * rescans on later changes to the folder. `onSync` hears of changes to the
   * sync files, where the folder is watched.
   */
  const scanOnStart = useCallback(
    (onSync?: () => void) => {
      if (folderQuery.data?.access !== 'granted') return;
      scanner.watch(platform, rescan, onSync);
      if (!scanner.started) void rescan();
    },
    [scanner, platform, folderQuery.data?.access, rescan],
  );

  return {
    folder: folderQuery.data,
    remembersAccess: platform.source.remembersAccess,
    scan,
    rescan,
    stopScan: useCallback(() => scanner.stop(), [scanner]),
    chooseFolder,
    reconnect,
    scanOnStart,
  };
}
