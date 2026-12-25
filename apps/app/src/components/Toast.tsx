import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How long a toast that needs no reading stays. */
export const TOAST_MS = 5000;

/**
 * Where toasts appear: along the bottom of the screen, above `offsetClass`'s
 * space. One live region, there from the start, so screen readers announce
 * each toast as it comes.
 */
export function ToastRegion({
  children,
  offsetClass = 'bottom-4',
}: {
  children: ReactNode;
  offsetClass?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed inset-x-0 z-30 flex flex-col items-center gap-2 px-4 pb-[env(safe-area-inset-bottom)] ${offsetClass}`}
    >
      {children}
    </div>
  );
}

/**
 * A passing message. With `autoHideMs` it goes by itself, waiting while the
 * pointer or focus is on it; without, it stays until closed.
 */
export function Toast({
  children,
  onClose,
  autoHideMs,
}: {
  children: ReactNode;
  /** Left out: the toast can't be closed (it shows something going on). */
  onClose?: (() => void) | undefined;
  autoHideMs?: number | undefined;
}) {
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  const [held, setHeld] = useState(false);

  useEffect(() => {
    if (!autoHideMs || held) return;
    const timer = setTimeout(() => close.current?.(), autoHideMs);
    return () => clearTimeout(timer);
  }, [autoHideMs, held]);

  return (
    <div
      className="pointer-events-auto flex w-full max-w-lg items-start gap-2 rounded-lg border border-stone-200 bg-white py-1 pr-1 pl-4 text-stone-900 shadow-lg dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div className="max-h-60 min-w-0 flex-1 overflow-y-auto py-1">{children}</div>
      {onClose && (
        <button
          type="button"
          aria-label="Dismiss"
          onClick={onClose}
          className="shrink-0 rounded-md p-2 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-700 dark:hover:text-stone-100"
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.75}
            strokeLinecap="round"
            className="h-4 w-4"
          >
            <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />
          </svg>
        </button>
      )}
    </div>
  );
}
