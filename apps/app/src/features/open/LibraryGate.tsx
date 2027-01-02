import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createLibrary } from '../../library/library.ts';
import { openLibrary, type Opened, type OpeningProgress } from '../../library/open.ts';
import { saverFor } from '../../library/saver.ts';
import { scanFolder } from '../../library/useScan.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { OpenLibraryContext } from './openLibraryContext.ts';

const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';
const buttonClass =
  'rounded-md border border-stone-300 px-4 py-2 text-sm font-medium disabled:opacity-50 dark:border-stone-600';

type GateState =
  { status: 'opening'; progress: OpeningProgress } | Opened | { status: 'failed'; error: string };

/**
 * Shows the app once its library is open: loaded from the library folder,
 * where it lives (ADR-0013). Until then, nothing that reads the library.
 */
export function LibraryGate({ children }: { children: ReactNode }) {
  const platform = usePlatform();
  const queryClient = useQueryClient();
  const [state, setState] = useState<GateState>({
    status: 'opening',
    progress: { step: 'opening' },
  });
  /** Bumped by each opening, so the app below starts afresh with the new library. */
  const [generation, setGeneration] = useState(0);
  const started = useRef(false);

  const open = useCallback(async () => {
    const saver = saverFor(platform, createLibrary(platform));
    saver.enable(false);
    setState({ status: 'opening', progress: { step: 'opening' } });
    try {
      const opened = await openLibrary(platform, (progress) =>
        setState({ status: 'opening', progress }),
      );
      queryClient.clear();
      setGeneration((g) => g + 1);
      if (opened.status === 'ready' && !opened.readOnly) saver.enable();
      setState(opened);
      // Books not found here yet (copied from another device's library): they open once found.
      if (opened.status === 'ready' && opened.unplaced)
        void scanFolder(platform, createLibrary(platform), () =>
          queryClient.invalidateQueries({ queryKey: ['books'] }),
        );
    } catch (e) {
      setState({ status: 'failed', error: e instanceof Error ? e.message : String(e) });
    }
  }, [platform, queryClient]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void open();
  }, [open]);

  const reconnect = async () => {
    if (await platform.source.reconnect()) await open();
  };
  const choose = async () => {
    if (!(await platform.source.pick())) return;
    await open();
    await scanFolder(
      platform,
      createLibrary(platform),
      () => void queryClient.invalidateQueries({ queryKey: ['books'] }),
    );
  };

  if (state.status === 'ready')
    return (
      <OpenLibraryContext.Provider value={{ reopen: open, readOnly: state.readOnly }}>
        {state.readOnly && <ReadOnlyNotice />}
        <div key={generation} className="contents">
          {children}
        </div>
      </OpenLibraryContext.Provider>
    );

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      {state.status === 'opening' ? (
        <>
          <p className="text-lg font-medium" role="status">
            {state.progress.step === 'moving'
              ? 'Moving your library into the library folder…'
              : 'Opening your library…'}
          </p>
          {state.progress.step === 'moving' && state.progress.total > 0 && (
            <p className="text-sm text-stone-500 dark:text-stone-400">
              Covers: {state.progress.done.toLocaleString()} of{' '}
              {state.progress.total.toLocaleString()}
            </p>
          )}
        </>
      ) : state.status === 'needs-access' ? (
        <>
          <p className="text-lg font-medium">Your library is in your library folder</p>
          <p className="max-w-sm text-sm text-stone-500 dark:text-stone-400">
            Allow Yuga Reader to use the folder again to open it.
          </p>
          <div className="flex gap-2">
            <button type="button" className={primaryButtonClass} onClick={() => void reconnect()}>
              Allow access
            </button>
            <button type="button" className={buttonClass} onClick={() => void choose()}>
              Choose another folder
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-lg font-medium" role="alert">
            Yuga Reader couldn’t open your library
          </p>
          <p className="max-w-md text-sm text-stone-500 dark:text-stone-400">{state.error}</p>
          <p className="max-w-md text-sm text-stone-500 dark:text-stone-400">
            It lives in the library folder: when that is offline, Yuga Reader waits for it.
          </p>
          <div className="flex gap-2">
            <button type="button" className={primaryButtonClass} onClick={() => void open()}>
              Try again
            </button>
            <button type="button" className={buttonClass} onClick={() => void choose()}>
              Choose another folder
            </button>
          </div>
        </>
      )}
    </main>
  );
}

function ReadOnlyNotice() {
  return (
    <aside
      aria-label="Changes aren’t saved"
      className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-100"
    >
      This browser can’t save changes to the library folder: they last until you close the page.
    </aside>
  );
}
