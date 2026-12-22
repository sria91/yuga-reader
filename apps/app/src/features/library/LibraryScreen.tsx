import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { ScanProgress, ScanSummary } from '../../library/library.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { useLibraryFolder, type ScanState } from '../../library/useScan.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { BookCover } from './BookCover.tsx';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

export function LibraryScreen({ onOpenBook }: { onOpenBook?: (bookId: string) => void }) {
  const platform = usePlatform();
  const library = useLibrary();
  const { folder, remembersAccess, scan, rescan, chooseFolder, reconnect, scanOnStart } =
    useLibraryFolder();

  const { data: info } = useQuery({ queryKey: ['platform-info'], queryFn: () => platform.info() });
  const { data: books } = useQuery({ queryKey: ['books'], queryFn: () => library.listBooks() });

  useEffect(scanOnStart, [scanOnStart]);
  const scanning = scan.status === 'scanning';

  return (
    <div className="flex min-h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-6 py-4 dark:border-stone-700">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Library</h1>
          {folder?.folder && (
            <p className="truncate text-xs text-stone-500 dark:text-stone-400">
              Folder: <span data-testid="library-folder-name">{folder.folder.name}</span>
            </p>
          )}
        </div>
        {folder?.access === 'granted' && (
          <div className="flex gap-2">
            <button
              type="button"
              disabled={scanning}
              // Without lasting access the picked files are a snapshot: rescanning means picking again.
              onClick={() => void (remembersAccess ? rescan() : reconnect())}
              className={buttonClass}
            >
              {scanning ? 'Scanning…' : 'Rescan'}
            </button>
            <button
              type="button"
              disabled={scanning}
              onClick={() => void chooseFolder()}
              className={buttonClass}
            >
              Change folder
            </button>
          </div>
        )}
      </header>

      {folder?.access === 'prompt' && folder.folder && (
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 px-6 py-3 text-sm dark:border-stone-700">
          <p className="flex-1">
            {remembersAccess
              ? `Yuga needs your permission again to read “${folder.folder.name}”.`
              : 'This browser can’t keep access to a folder between visits, so choose it again each time.'}
          </p>
          <button type="button" onClick={() => void reconnect()} className={primaryButtonClass}>
            {remembersAccess
              ? `Allow access to “${folder.folder.name}”`
              : `Choose “${folder.folder.name}” again`}
          </button>
        </div>
      )}

      <div role="status" aria-live="polite" className="px-6 empty:hidden">
        <ScanStatus scan={scan} />
      </div>

      {books && books.length > 0 ? (
        <main className="grid flex-1 grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] content-start gap-6 p-6">
          {books.map((book) => (
            <article key={book.id}>
              <button
                type="button"
                onClick={() => onOpenBook?.(book.id)}
                className="flex w-full flex-col gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-4"
              >
                <BookCover coverPath={book.coverPath} title={book.title} />
                {book.progressPct > 0 && (
                  <div
                    role="progressbar"
                    aria-label={`${Math.round(book.progressPct)}% read`}
                    aria-valuenow={Math.round(book.progressPct)}
                    className="h-1 overflow-hidden rounded bg-stone-200 dark:bg-stone-700"
                  >
                    <div
                      className="h-full bg-stone-700 dark:bg-stone-300"
                      style={{ width: `${book.progressPct}%` }}
                    />
                  </div>
                )}
                <span>
                  <span className="line-clamp-2 text-sm font-medium">{book.title}</span>
                  {book.authors && (
                    <span className="line-clamp-1 text-xs text-stone-500 dark:text-stone-400">
                      {book.authors}
                    </span>
                  )}
                </span>
              </button>
            </article>
          ))}
        </main>
      ) : (
        <main className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          {!books || !folder ? (
            <p className="text-lg font-medium">Loading…</p>
          ) : folder.access === 'none' ? (
            <>
              <p className="text-lg font-medium">Choose your library folder</p>
              <p className="max-w-sm text-sm text-stone-500 dark:text-stone-400">
                Yuga reads the EPUB books in a folder and its subfolders, where they are. Nothing is
                copied.
              </p>
              <button
                type="button"
                onClick={() => void chooseFolder()}
                className={primaryButtonClass}
              >
                Choose folder
              </button>
            </>
          ) : scanning ? (
            <p className="text-lg font-medium">Looking for books…</p>
          ) : (
            <>
              <p className="text-lg font-medium">No books found</p>
              {folder.access === 'granted' && (
                <p className="text-sm text-stone-500 dark:text-stone-400">
                  Add EPUB files to “{folder.folder?.name}”, then rescan.
                </p>
              )}
            </>
          )}
        </main>
      )}

      <footer className="px-6 py-3 text-xs text-stone-500 dark:text-stone-400">
        {info ? `${info.kind} · ${info.os} · core ${info.coreVersion}` : 'Loading…'}
      </footer>
    </div>
  );
}

function ScanStatus({ scan }: { scan: ScanState }) {
  if (scan.status === 'scanning')
    return <p className="py-2 text-sm">{progressText(scan.progress)}</p>;
  if (scan.status === 'failed')
    return <p className="py-2 text-sm text-red-700 dark:text-red-400">Scan failed: {scan.error}</p>;
  if (scan.status === 'done') return <ScanSummaryView summary={scan.summary} />;
  return null;
}

function progressText(progress: ScanProgress | null): string {
  if (!progress) return 'Scanning…';
  if (progress.phase === 'listing') return `Scanning… found ${count(progress.found, 'book')}`;
  return `Scanning… reading ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`;
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${n === 1 ? noun : `${noun}s`}`;
}

function ScanSummaryView({ summary }: { summary: ScanSummary }) {
  const { added, restored, removed, duplicates, failed } = summary;
  const parts = [
    added && `${count(added, 'book')} added`,
    restored && `${restored.toLocaleString()} back`,
    removed && `${removed.toLocaleString()} no longer in the folder`,
    duplicates.length && `${count(duplicates.length, 'duplicate')} skipped`,
    failed.length && `${failed.length.toLocaleString()} couldn’t be read`,
  ].filter(Boolean);
  return (
    <div className="py-2 text-sm">
      <p>{parts.length ? `${parts.join(' · ')}.` : 'Library is up to date.'}</p>
      {failed.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer">Files that couldn’t be read</summary>
          <ul className="mt-1 text-red-700 dark:text-red-400">
            {failed.map((f) => (
              <li key={f.path}>
                {f.path}: {f.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
