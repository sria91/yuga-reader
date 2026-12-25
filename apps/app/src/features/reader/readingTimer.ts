/**
 * Measures reading time in an open book, leaving idle time out (ADR-0011).
 *
 * The reader reports activity: a page turn, a selection, a key press, read
 * aloud going on. Time between two reports counts as reading if they are at
 * most `idleMs` apart; a longer gap counts for nothing and starts a new
 * session, as does local midnight. While the app is hidden nothing counts,
 * and coming back within `idleMs` goes on with the same session.
 */
import type { ReadingSession } from '../../library/readingStats.ts';
import { localDay } from '../../library/readingStats.ts';

/** A page left this long without a sign of reading is not being read. */
export const IDLE_MS = 5 * 60_000;

export interface ReadingTimerOptions {
  bookId: string;
  /** Saves a session's latest state; called with the same id as it grows. */
  save: (session: ReadingSession) => void;
  newId: () => string;
  now?: () => number;
  idleMs?: number;
}

export interface ReadingTimer {
  /** Something showed the book is being read; `fraction` (0–1) is where, if known. */
  activity(fraction?: number): void;
  /** The app was hidden or the book closed: counts up to now, then nothing until `activity`. */
  pause(): void;
  /** Saves the session as it stands. */
  flush(): void;
}

export function createReadingTimer({
  bookId,
  save,
  newId,
  now = Date.now,
  idleMs = IDLE_MS,
}: ReadingTimerOptions): ReadingTimer {
  let session: {
    id: string;
    day: string;
    startedAt: number;
    endedAt: number;
    activeMs: number;
    startPct: number | null;
    endPct: number | null;
  } | null = null;
  /** When the last activity was; null while paused. */
  let last: number | null = null;
  /** When the timer was paused: a short pause keeps the session going. */
  let pausedAt: number | null = null;
  let pct: number | null = null;
  let dirty = false;

  const flush = () => {
    if (!session || !dirty) return;
    dirty = false;
    save({
      id: session.id,
      bookId,
      day: session.day,
      startedAt: new Date(session.startedAt).toISOString(),
      endedAt: new Date(session.endedAt).toISOString(),
      activeS: Math.round(session.activeMs / 1000),
      startPct: session.startPct,
      endPct: session.endPct,
    });
  };

  /** Counts the time since the last activity, if it wasn't an idle spell. */
  const count = (t: number) => {
    if (!session || last === null) return;
    const gap = t - last;
    if (gap < 0 || gap > idleMs) return;
    session.activeMs += gap;
    session.endedAt = t;
    dirty = true;
  };

  return {
    activity(fraction) {
      const t = now();
      if (fraction !== undefined && Number.isFinite(fraction)) {
        pct = Math.round(Math.min(Math.max(fraction, 0), 1) * 10000) / 100;
      }
      const since = last ?? pausedAt;
      const idle = since === null || t - since > idleMs || t < since;
      count(t);
      if (!session || idle || localDay(new Date(t)) !== session.day) {
        flush();
        session = {
          id: newId(),
          day: localDay(new Date(t)),
          startedAt: t,
          endedAt: t,
          activeMs: 0,
          startPct: pct,
          endPct: pct,
        };
      }
      session.startPct ??= pct;
      if (session.endPct !== pct) {
        session.endPct = pct;
        dirty = session.activeMs > 0 || dirty;
      }
      last = t;
      pausedAt = null;
    },

    pause() {
      const t = now();
      count(t);
      if (last !== null) pausedAt = t;
      last = null;
      flush();
    },

    flush,
  };
}
