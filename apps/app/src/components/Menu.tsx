import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useBack } from './useBack.ts';

export interface MenuItem {
  label: string;
  /** Shown before the label; decorative, so hidden from screen readers. */
  icon?: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
}

/**
 * A button that opens a list of actions (the ARIA menu button pattern):
 * arrow keys move between them, Escape or a click elsewhere closes it, and
 * focus goes back to the button. A click elsewhere only closes it: a layer
 * under the menu takes it, so it doesn't also press what it lands on (or
 * reach a book's frame, which the page's own events don't see).
 */
export function Menu({
  label,
  children,
  items,
  buttonClassName,
  align = 'end',
}: {
  /** The button's accessible name. */
  label: string;
  /** What the button shows; `label` if left out. */
  children?: ReactNode;
  items: MenuItem[];
  buttonClassName: string;
  align?: 'start' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const id = useId();

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };
  useBack(open ? () => close(false) : null);

  useEffect(() => {
    if (!open) return;
    list.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
  }, [open]);

  const move = (step: 1 | -1) => {
    const all = Array.from(
      list.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)') ?? [],
    );
    const at = all.indexOf(document.activeElement as HTMLElement);
    all[(at + step + all.length) % all.length]?.focus();
  };

  return (
    <div className="relative">
      <button
        ref={button}
        type="button"
        aria-label={children ? label : undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={buttonClassName}
        onClick={() => setOpen((o) => !o)}
      >
        {children ?? label}
      </button>
      {open && (
        // Closes on click, not on pointerdown: the whole tap ends here.
        <div
          data-testid="menu-backdrop"
          className="fixed inset-0 z-20"
          onClick={() => close(false)}
        />
      )}
      {open && (
        <ul
          ref={list}
          id={id}
          role="menu"
          aria-label={label}
          className={`absolute top-full z-30 mt-1 min-w-56 rounded-lg border border-current/15 bg-(--menu-bg,white) py-1 text-sm shadow-lg dark:bg-(--menu-bg,var(--color-stone-900)) ${
            align === 'end' ? 'right-0' : 'left-0'
          }`}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.stopPropagation();
              close();
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(-1);
            } else if (e.key === 'Tab') close(false);
          }}
        >
          {items.map((item) => (
            <li key={item.label} role="none">
              <button
                type="button"
                role="menuitem"
                disabled={item.disabled}
                // The first item takes focus on opening; it looks chosen only by keyboard.
                className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-current/10 focus:outline-none focus-visible:bg-current/10 disabled:opacity-40"
                onClick={() => {
                  close();
                  item.onSelect();
                }}
              >
                {item.icon}
                {item.label}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
