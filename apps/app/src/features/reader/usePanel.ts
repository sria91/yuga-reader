import { useEffect, useRef } from 'react';
import { useBack } from '../../components/useBack.ts';

/**
 * Behaviour shared by the overlay panels and dialogs: Escape, and the back
 * gesture, close them wherever focus is (a stepper button that becomes
 * disabled drops focus to <body>), and focus moves into the panel when it
 * opens.
 */
export function usePanel<T extends HTMLElement>(onClose: () => void) {
  const ref = useRef<T>(null);
  useBack(onClose);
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
