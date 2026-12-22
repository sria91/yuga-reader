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
      });
      this.set({ status: 'done', summary });
    } catch (e) {
      this.set({ status: 'failed', error: e instanceof Error ? e.message : String(e) });
    } finally {
      onBooksChanged();
    }
  }
}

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

  /** The scan on app start: once per session, once access is granted. */
  const scanOnStart = useCallback(() => {
    if (!scanner.started && folderQuery.data?.access === 'granted') void rescan();
  }, [scanner, folderQuery.data?.access, rescan]);

  return {
    folder: folderQuery.data,
    remembersAccess: platform.source.remembersAccess,
    scan,
    rescan,
    chooseFolder,
    reconnect,
    scanOnStart,
  };
}
