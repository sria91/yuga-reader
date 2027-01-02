import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import type { CalibreImportProgress, CalibreImportSummary } from '../../library/library.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { Dialog } from './Selection.tsx';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${n === 1 ? noun : `${noun}s`}`;
}

/**
 * Asks before giving books Calibre's details (ADR-0006), then imports them,
 * showing how far it has got. Closes with what was done, or nothing if cancelled.
 */
export function CalibreImportDialog({
  libraries,
  folderName,
  onClose,
}: {
  /** Where the Calibre libraries are, relative to the folder ("" is the folder itself). */
  libraries: string[];
  folderName: string;
  onClose: (summary?: CalibreImportSummary) => void;
}) {
  const library = useLibrary();
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<CalibreImportProgress | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  const where =
    libraries.length > 1
      ? `the ${libraries.length.toLocaleString()} Calibre libraries in “${folderName}”`
      : `the Calibre library in “${libraries[0] || folderName}”`;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setImporting(true);
    setError(null);
    void (async () => {
      try {
        controller.current = new AbortController();
        const summary = await library.importCalibre(setProgress, controller.current.signal);
        onClose(summary);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setImporting(false);
        setProgress(null);
      } finally {
        // Titles, authors, tags and covers all changed.
        void queryClient.invalidateQueries();
      }
    })();
  };

  return (
    <Dialog
      title="Import from Calibre"
      onClose={() => {
        if (!importing) onClose();
      }}
      onSubmit={submit}
    >
      <p className="text-sm">
        The books of {where} will take Calibre’s title, authors, series, tags, description,
        publisher and cover, in place of their details in Yuga Reader, including any you have
        edited. What Calibre leaves empty is kept.
      </p>
      <p className="text-sm text-stone-600 dark:text-stone-300">
        Calibre’s library isn’t changed. Later changes in Calibre come over when you import again.
      </p>
      <p role="status" aria-live="polite" className="text-sm empty:hidden">
        {progress &&
          `${progress.phase === 'details' ? 'Importing details' : 'Importing covers'}… ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`}
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={() => (importing ? controller.current?.abort() : onClose())}
          className={buttonClass}
        >
          {importing ? 'Stop' : 'Cancel'}
        </button>
        <button type="submit" disabled={importing} className={primaryButtonClass}>
          {importing ? 'Importing…' : 'Import'}
        </button>
      </div>
    </Dialog>
  );
}

/** What an import did, under the scan status. */
export function CalibreImportSummaryView({ summary }: { summary: CalibreImportSummary }) {
  const { updated, covers, notInLibrary, failedCovers, stopped } = summary;
  return (
    <div className="py-2 text-sm">
      <p>
        {stopped && 'Calibre import stopped. '}
        {`Imported Calibre’s details for ${count(updated, 'book')}`}
        {covers ? `, with ${count(covers, 'cover')}` : ''}.{stopped && ' Import again to finish.'}
        {notInLibrary > 0 &&
          ` ${count(notInLibrary, 'Calibre book')} ${notInLibrary === 1 ? 'isn’t' : 'aren’t'} in the library yet: rescan, then import again.`}
      </p>
      {failedCovers.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer">
            {count(failedCovers.length, 'cover')} couldn’t be used
          </summary>
          <ul className="mt-1 text-red-700 dark:text-red-400">
            {failedCovers.map((path) => (
              <li key={path}>{path}</li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
