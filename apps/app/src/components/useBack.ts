import { useEffect, useRef } from 'react';

/**
 * What the system's back gesture or button does (Android): closes what was
 * opened last (a dialog, panel, menu or drawer, or leaves selecting), else
 * goes from the screen shown back to the library. Everything that closes on
 * Escape takes part, through `useBack`.
 *
 * Screens sit below overlays whatever order they were registered in: a
 * component's effects run before its parent's, so a screen opening with a
 * panel already shown would otherwise land above it.
 */
type Level = 'overlay' | 'screen';

interface Entry {
  level: Level;
  back: () => void;
}

const entries: Entry[] = [];

/** While `onBack` is given, the back gesture calls it (if nothing opened since is open). */
export function useBack(onBack: (() => void) | null | undefined, level: Level = 'overlay') {
  const latest = useRef(onBack);
  useEffect(() => {
    latest.current = onBack;
  });
  const active = !!onBack;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { level, back: () => latest.current?.() };
    entries.push(entry);
    return () => {
      const i = entries.indexOf(entry);
      if (i >= 0) entries.splice(i, 1);
    };
  }, [active, level]);
}

/** Goes back a step. False where there is nowhere to go back to: the library, as it is. */
export function goBack(): boolean {
  const top =
    entries.findLast((e) => e.level === 'overlay') ?? entries.findLast((e) => e.level === 'screen');
  if (!top) return false;
  top.back();
  return true;
}
