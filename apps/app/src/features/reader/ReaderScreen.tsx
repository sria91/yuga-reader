import {
  createReader,
  type ReaderController,
  type RelocateEvent,
  type TocItem,
} from '@yuga/reader';
import { useEffect, useRef, useState } from 'react';
import { useLibrary } from '../../library/useLibrary.ts';
import { TocPanel } from './TocPanel.tsx';

const SAVE_DELAY_MS = 500;

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

export function ReaderScreen({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const library = useLibrary();
  const container = useRef<HTMLDivElement>(null);
  const controller = useRef<ReaderController | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [title, setTitle] = useState('');
  const [toc, setToc] = useState<TocItem[]>([]);
  const [location, setLocation] = useState<RelocateEvent | null>(null);
  const [tocOpen, setTocOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let reader: ReaderController | null = null;
    let pending: RelocateEvent | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      clearTimeout(timer);
      if (!pending) return;
      const { cfi, fraction } = pending;
      pending = null;
      void library.saveReadingPosition(bookId, { cfi, fraction }).catch((e) => console.error(e));
    };
    // Mobile OSes may kill a backgrounded app without warning: save when hidden.
    const onHide = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);

    (async () => {
      const [book, state, bytes] = await Promise.all([
        library.getBook(bookId),
        library.getReadingState(bookId),
        library.readBookBytes(bookId),
      ]);
      if (cancelled || !container.current) return;
      setTitle(book?.title ?? '');
      reader = await createReader(container.current);
      if (cancelled) return reader.destroy();
      controller.current = reader;
      reader.on('relocate', (e) => {
        setLocation(e);
        pending = e;
        clearTimeout(timer);
        timer = setTimeout(flush, SAVE_DELAY_MS);
      });
      reader.on('error', (e) => console.warn('Reader:', e.message));
      const opened = await reader.open(
        bytes,
        state?.cfi ? { startAt: state.cfi as never } : undefined,
      );
      if (cancelled) return;
      setToc(opened.toc);
      setStatus({ kind: 'ready' });
    })().catch((e: unknown) => {
      if (!cancelled)
        setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    });

    return () => {
      cancelled = true;
      flush();
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      reader?.destroy();
      controller.current = null;
    };
  }, [library, bookId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tocOpen) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') void controller.current?.next();
      if (e.key === 'ArrowLeft' || e.key === 'PageUp') void controller.current?.prev();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tocOpen]);

  const percent = location ? Math.round(location.fraction * 100) : null;
  const buttonClass =
    'rounded-md px-3 py-2 text-sm font-medium hover:bg-stone-200 disabled:opacity-40 dark:hover:bg-stone-700';

  return (
    <div className="flex h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex items-center gap-2 border-b border-stone-200 px-2 py-2 dark:border-stone-700">
        <button type="button" className={buttonClass} onClick={onClose}>
          ← Library
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-sm font-medium">{title}</h1>
        <button
          type="button"
          className={buttonClass}
          disabled={toc.length === 0}
          aria-expanded={tocOpen}
          onClick={() => setTocOpen((o) => !o)}
        >
          Contents
        </button>
      </header>

      <main className="relative min-h-0 flex-1">
        <div ref={container} className="absolute inset-0" data-testid="reader-view" />
        {status.kind === 'loading' && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-stone-500">
            Opening…
          </p>
        )}
        {status.kind === 'error' && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-8 text-center"
          >
            <p className="font-medium">This book could not be opened</p>
            <p className="text-sm text-stone-500">{status.message}</p>
          </div>
        )}
        {tocOpen && (
          <TocPanel
            items={toc}
            currentHref={location?.tocItem?.href}
            onSelect={(href) => {
              setTocOpen(false);
              void controller.current?.goTo(href);
            }}
            onClose={() => setTocOpen(false)}
          />
        )}
      </main>

      <footer className="flex items-center gap-2 border-t border-stone-200 px-2 py-1 dark:border-stone-700">
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          onClick={() => void controller.current?.prev()}
        >
          Previous
        </button>
        <p
          className="min-w-0 flex-1 truncate text-center text-xs text-stone-500 dark:text-stone-400"
          aria-live="polite"
        >
          {location?.tocItem?.label}
          {percent !== null && <span data-testid="reader-progress"> · {percent}%</span>}
        </p>
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          onClick={() => void controller.current?.next()}
        >
          Next
        </button>
      </footer>
    </div>
  );
}
