import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { usePlatform } from '../platform/PlatformContext.tsx';
import type { FolderAccess, LibraryFolder, PlatformAdapter } from '../platform/types.ts';
import type { Library, ScanProgress, ScanSummary } from './library.ts';
import { useOpenLibrary } from '../features/open/openLibraryContext.ts';
import { drawPdfCoversLater, onPdfCover } from './pdfCovers.ts';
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
  /** Whether this app session has scanned yet. */
  started = false;
  private watching = false;
  private controller: AbortController | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly platform: PlatformAdapter) {}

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
      // New PDFs have no cover till their first page is drawn.
      void drawPdfCoversLater(this.platform, library);
    }
  }

  /** Stops the running scan, keeping what it found. */
  stop() {
    this.controller?.abort();
  }

  /**
   * Watches the folder's sync files, where the platform can, for the rest of
   * the session. Books are never scanned on their own: only by hand (Rescan).
   * Starts once; later calls do nothing.
   */
  watchSync(platform: PlatformAdapter, onSync: () => void) {
    if (this.watching) return;
    this.watching = true;
    void platform.source.watch(() => {}, onSync).catch(() => false);
  }
}

/** How often a running scan refreshes the library grid. */
const REFRESH_MS = 2000;

/** Scans as Rescan does, from outside the library screen (the gate, after choosing a folder). */
export function scanFolder(
  platform: PlatformAdapter,
  library: Library,
  onBooksChanged: () => void,
) {
  return scannerFor(platform).run(library, onBooksChanged);
}

const scanners = new WeakMap<PlatformAdapter, Scanner>();
function scannerFor(platform: PlatformAdapter): Scanner {
  let scanner = scanners.get(platform);
  if (!scanner) scanners.set(platform, (scanner = new Scanner(platform)));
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
  // A PDF's cover, drawn in the background: show it.
  useEffect(
    () => onPdfCover(platform, () => void queryClient.invalidateQueries({ queryKey: ['books'] })),
    [platform, queryClient],
  );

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

  /**
   * Asks for a folder, and scans it if one was chosen: the one time books
   * are looked for without Rescan. Resolves to whether one was.
   */
  const gate = useOpenLibrary();
  const chooseFolder = useCallback(async () => {
    const folder = await platform.source.pick();
    // Another folder holds another library (ADR-0013): open that one first.
    if (folder && gate) await gate.reopen();
    else await queryClient.invalidateQueries({ queryKey: ['library-folder'] });
    if (folder) await rescan();
    return folder !== null;
  }, [platform, queryClient, rescan, gate]);

  const reconnect = useCallback(async () => {
    const ok = await platform.source.reconnect();
    await queryClient.invalidateQueries({ queryKey: ['library-folder'] });
    return ok;
  }, [platform, queryClient]);

  /** Hears of changes to the sync files, where the folder is watched. */
  const watchSync = useCallback(
    (onSync: () => void) => {
      if (folderQuery.data?.access !== 'granted') return;
      scanner.watchSync(platform, onSync);
    },
    [scanner, platform, folderQuery.data?.access],
  );

  return {
    folder: folderQuery.data,
    remembersAccess: platform.source.remembersAccess,
    scan,
    rescan,
    stopScan: useCallback(() => scanner.stop(), [scanner]),
    chooseFolder,
    reconnect,
    /** Whether this app session has scanned yet. */
    scanned: scanner.started,
    watchSync,
  };
}
