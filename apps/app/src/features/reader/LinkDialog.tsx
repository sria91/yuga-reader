import { useId, useState } from 'react';
import { usePanel } from './usePanel.ts';

/**
 * Asks before leaving the book. A link's text can say anything, so the dialog
 * shows the real destination.
 */
export function LinkDialog({
  url,
  onOpen,
  onClose,
}: {
  url: string;
  onOpen: (url: string) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = usePanel<HTMLDivElement>(onClose);
  const titleId = useId();
  const [error, setError] = useState<string | null>(null);
  const isMail = url.startsWith('mailto:');

  return (
    <div className="absolute inset-0 z-20 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        className="absolute inset-0 bg-black/20"
        onClick={onClose}
      />
      <div
        ref={dialog}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex w-96 max-w-full flex-col gap-3 rounded-lg border border-current/15 bg-(--reader-bg) p-4 shadow-xl"
      >
        <h2 id={titleId} className="font-semibold">
          {isMail ? 'Write an email?' : 'Open this link in your browser?'}
        </h2>
        <p className="rounded bg-current/5 px-2 py-1.5 font-mono text-sm break-all">
          {isMail ? url.slice('mailto:'.length) : url}
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            Could not open it: {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button
            type="button"
            className="rounded-md px-3 py-2 text-sm font-medium hover:bg-current/10"
            onClick={onClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded-md bg-current/10 px-3 py-2 text-sm font-semibold hover:bg-current/15"
            onClick={() =>
              onOpen(url).then(onClose, (e: unknown) =>
                setError(e instanceof Error ? e.message : String(e)),
              )
            }
          >
            {isMail ? 'Open mail' : 'Open link'}
          </button>
        </div>
      </div>
    </div>
  );
}
