import { useEffect, useRef } from 'react';

/**
 * Behaviour shared by the reader's overlay panels: Escape closes them wherever
 * focus is (a stepper button that becomes disabled drops focus to <body>),
 * and focus moves into the panel when it opens.
 */
export function usePanel<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return ref;
}
