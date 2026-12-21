import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';
import type { ImportFile, ImportResult } from '../../library/library.ts';
import { useInboxImport } from '../../library/useInbox.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { BookCover } from './BookCover.tsx';
import { useFileDrop } from './useFileDrop.ts';

export function LibraryScreen({ onOpenBook }: { onOpenBook?: (bookId: string) => void }) {
  const platform = usePlatform();
  const library = useLibrary();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);

  const { data: info } = useQuery({ queryKey: ['platform-info'], queryFn: () => platform.info() });
  const { data: books } = useQuery({ queryKey: ['books'], queryFn: () => library.listBooks() });

  const importBooks = useMutation({
    mutationFn: (files: ImportFile[]) => library.importBooks(files),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['books'] }),
  });
  // Books shared to the app or opened with it from the OS.
  useInboxImport(importBooks.mutateAsync, importBooks.isPending);
  const dragging = useFileDrop((files) => {
    if (!importBooks.isPending) importBooks.mutate(files);
  });

  return (
    <div className="flex min-h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex items-center justify-between border-b border-stone-200 px-6 py-4 dark:border-stone-700">
        <h1 className="text-xl font-semibold">Library</h1>
        <input
          ref={fileInput}
          type="file"
          accept=".epub,application/epub+zip"
          multiple
          hidden
          data-testid="import-input"
          onChange={(e) => {
            const files = Array.from(e.currentTarget.files ?? []);
            e.currentTarget.value = '';
            if (files.length) importBooks.mutate(files);
          }}
        />
        <button
          type="button"
          disabled={importBooks.isPending}
          onClick={() => fileInput.current?.click()}
          className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
        >
          {importBooks.isPending ? 'Importing…' : 'Import books'}
        </button>
      </header>

      <div role="status" aria-live="polite" className="px-6 empty:hidden">
        {importBooks.data && <ImportSummary results={importBooks.data} />}
        {importBooks.error && (
          <p className="py-2 text-sm text-red-700">{importBooks.error.message}</p>
        )}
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
        <main className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
          <p className="text-lg font-medium">{books ? 'Your library is empty' : 'Loading…'}</p>
          {books && (
            <p className="text-sm text-stone-500 dark:text-stone-400">
              Import EPUB books, or drop them here.
            </p>
          )}
        </main>
      )}

      {dragging && (
        <div
          data-testid="drop-overlay"
          className="pointer-events-none fixed inset-3 z-20 flex items-center justify-center rounded-xl border-2 border-dashed border-stone-500 bg-stone-50/90 text-lg font-medium dark:border-stone-400 dark:bg-stone-900/90"
        >
          {importBooks.isPending ? 'Wait for the current import to finish' : 'Drop books to import'}
        </div>
      )}

      <footer className="px-6 py-3 text-xs text-stone-500 dark:text-stone-400">
        {info ? `${info.kind} · ${info.os} · core ${info.coreVersion}` : 'Loading…'}
      </footer>
    </div>
  );
}

function ImportSummary({ results }: { results: ImportResult[] }) {
  const imported = results.filter((r) => r.status === 'imported').length;
  const duplicates = results.filter((r) => r.status === 'duplicate').length;
  const failed = results.filter((r) => r.status === 'failed');
  const parts = [
    imported && `Imported ${imported} ${imported === 1 ? 'book' : 'books'}`,
    duplicates && `${duplicates} already in your library`,
    failed.length && `${failed.length} could not be read`,
  ].filter(Boolean);
  return (
    <div className="py-2 text-sm">
      <p>{parts.join(' · ')}.</p>
      {failed.length > 0 && (
        <ul className="mt-1 text-xs text-red-700 dark:text-red-400">
          {failed.map((r) => (
            <li key={r.fileName}>
              {r.fileName}: {r.error}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
