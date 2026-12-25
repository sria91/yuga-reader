import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How long a toast that needs no reading stays. */
export const TOAST_MS = 5000;

/**
 * Where toasts appear: along the bottom of the screen, `bottom` pixels up
 * (above a bar there). One live region, there from the start, so screen
 * readers announce each toast as it comes.
 */
export function ToastRegion({ children, bottom = 0 }: { children: ReactNode; bottom?: number }) {
  return (
    <div
      role="status"
      aria-live="polite"
      style={{ bottom }}
      className="pointer-events-none fixed inset-x-0 z-30 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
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
  // Held while the pointer is on it or focus is in it: either one keeps it.
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;

  useEffect(() => {
    if (!autoHideMs || held) return;
    const timer = setTimeout(() => close.current?.(), autoHideMs);
    return () => clearTimeout(timer);
  }, [autoHideMs, held]);

  return (
    <div
      className="pointer-events-auto flex w-full max-w-lg items-start gap-2 rounded-lg border border-stone-200 bg-white py-1 pr-1 pl-4 text-stone-900 shadow-lg dark:border-stone-700 dark:bg-stone-800 dark:text-stone-100"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      // Focus moving between its own controls doesn't let it go.
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
      }}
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
