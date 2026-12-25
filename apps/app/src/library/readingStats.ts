/**
 * Reading statistics: time spent reading, by day and by book, the reading
 * streak, and books finished (ADR-0011).
 *
 * The reader records sessions (`ReadingTimer`); everything else is worked
 * out from them when asked. Days are the reader's local dates, as recorded.
 */
import type { Database } from '@yuga/db';

/** One sitting with a book, as the reader records it. */
export interface ReadingSession {
  id: string;
  bookId: string;
  /** Local date, YYYY-MM-DD. */
  day: string;
  startedAt: string;
  endedAt: string;
  /** Seconds the reader was in use; idle time left out. */
  activeS: number;
  /** Where in the book it began and ended, 0–100; null if not known. */
  startPct: number | null;
  endPct: number | null;
}

export interface DayTotal {
  day: string;
  seconds: number;
}

export interface StatsSummary {
  todayS: number;
  /** Today and the 6 days before it. */
  weekS: number;
  /** Since 1 January. */
  yearS: number;
  /** The last 30 days, oldest first, with days not read as 0. */
  days: DayTotal[];
  streak: {
    /** Days in a row read up to today, or up to yesterday if today hasn't been read yet. */
    current: number;
    longest: number;
    readToday: boolean;
  };
  /** Books finished since 1 January, latest first. */
  finished: { id: string; title: string; finishedAt: string }[];
}

export interface BookStats {
  seconds: number;
  sessions: number;
  /** Estimated seconds of reading left; null until there's enough to go on. */
  leftS: number | null;
}

/** A day needs this much reading to keep the streak going. */
export const STREAK_MIN_S = 60;
/** The estimate needs this much reading time, and this much of the book read, first. */
const ESTIMATE_MIN_S = 5 * 60;
const ESTIMATE_MIN_PCT = 1;
/**
 * Faster than this (percent of the book per minute) is jumping, not reading:
 * a session going to a chapter by the contents is left out of the estimate.
 */
const ESTIMATE_MAX_PCT_PER_MIN = 5;

const pad = (n: number) => String(n).padStart(2, '0');

/** The local date of `when`, YYYY-MM-DD. */
export function localDay(when: Date): string {
  return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`;
}

/** The local date `days` after `day` (before, if negative). */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return localDay(new Date(y, m - 1, d + days));
}

/** Current and longest runs of consecutive days in `days` (sorted, unique). */
export function streaks(days: string[], today: string): StatsSummary['streak'] {
  let longest = 0;
  let run = 0;
  let previous: string | null = null;
  for (const day of days) {
    run = previous && addDays(previous, 1) === day ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  const readToday = previous === today;
  const current = previous === today || previous === addDays(today, -1) ? run : 0;
  return { current, longest, readToday };
}

const clampPct = (pct: number | null) =>
  pct === null || !Number.isFinite(pct) ? null : Math.min(Math.max(pct, 0), 100);

export function createReadingStats(db: Database) {
  return {
    /**
     * Saves a session, or its latest state: the reader saves the same session
     * again as it goes on. A session with no reading time is not kept.
     */
    async record(session: ReadingSession): Promise<void> {
      const activeS = Math.max(0, Math.round(session.activeS));
      if (!activeS) return;
      await db.batch([
        {
          sql: `INSERT INTO reading_sessions
                  (id, book_id, day, started_at, ended_at, active_s, start_pct, end_pct)
                SELECT ?, id, ?, ?, ?, ?, ?, ? FROM books WHERE id = ?
                ON CONFLICT (id) DO UPDATE SET
                  ended_at = excluded.ended_at,
                  active_s = excluded.active_s,
                  end_pct = excluded.end_pct`,
          params: [
            session.id,
            session.day,
            session.startedAt,
            session.endedAt,
            activeS,
            clampPct(session.startPct),
            clampPct(session.endPct),
            session.bookId,
          ],
        },
        {
          sql: `UPDATE reading_state SET time_read_s =
                  (SELECT coalesce(sum(active_s), 0) FROM reading_sessions WHERE book_id = ?)
                WHERE book_id = ?`,
          params: [session.bookId, session.bookId],
        },
      ]);
    },

    /** The statistics screen's figures, as of `now`. */
    async summary(now: Date = new Date()): Promise<StatsSummary> {
      const today = localDay(now);
      const yearStart = `${now.getFullYear()}-01-01`;
      const monthStart = addDays(today, -29);
      const weekStart = addDays(today, -6);

      const [totals, finished] = await Promise.all([
        db.select<{ day: string; seconds: number }>(
          `SELECT day, sum(active_s) AS seconds FROM reading_sessions
           GROUP BY day ORDER BY day`,
        ),
        db.select<{ id: string; title: string; finished_at: string }>(
          `SELECT b.id, b.title, rs.finished_at FROM reading_state rs
           JOIN books b ON b.id = rs.book_id
           WHERE rs.status = 'finished' AND rs.finished_at >= ? AND b.deleted_at IS NULL
           ORDER BY rs.finished_at DESC`,
          [new Date(now.getFullYear(), 0, 1).toISOString()],
        ),
      ]);

      const byDay = new Map(totals.map((t) => [t.day, t.seconds]));
      const sumSince = (since: string) =>
        totals.reduce((s, t) => (t.day >= since && t.day <= today ? s + t.seconds : s), 0);
      const days: DayTotal[] = Array.from({ length: 30 }, (_, i) => {
        const day = addDays(monthStart, i);
        return { day, seconds: byDay.get(day) ?? 0 };
      });
      const streakDays = totals
        .filter((t) => t.seconds >= STREAK_MIN_S && t.day <= today)
        .map((t) => t.day);

      return {
        todayS: byDay.get(today) ?? 0,
        weekS: sumSince(weekStart),
        yearS: sumSince(yearStart),
        days,
        streak: streaks(streakDays, today),
        finished: finished.map((f) => ({ id: f.id, title: f.title, finishedAt: f.finished_at })),
      };
    },

    /** Time spent in one book, and an estimate of the time left. */
    async book(bookId: string): Promise<BookStats> {
      const [sessions, [state]] = await Promise.all([
        db.select<{ active_s: number; start_pct: number | null; end_pct: number | null }>(
          'SELECT active_s, start_pct, end_pct FROM reading_sessions WHERE book_id = ?',
          [bookId],
        ),
        db.select<{ progress_pct: number; status: string }>(
          'SELECT progress_pct, status FROM reading_state WHERE book_id = ?',
          [bookId],
        ),
      ]);
      const seconds = sessions.reduce((s, r) => s + r.active_s, 0);

      // The pace: reading time over the share of the book it covered.
      let paceS = 0;
      let pacePct = 0;
      for (const r of sessions) {
        if (r.start_pct === null || r.end_pct === null) continue;
        const gain = r.end_pct - r.start_pct;
        if (gain <= 0 || gain / (r.active_s / 60) > ESTIMATE_MAX_PCT_PER_MIN) continue;
        paceS += r.active_s;
        pacePct += gain;
      }
      const leftPct = state && state.status !== 'finished' ? 100 - state.progress_pct : null;
      const leftS =
        leftPct !== null && paceS >= ESTIMATE_MIN_S && pacePct >= ESTIMATE_MIN_PCT
          ? Math.round((leftPct * paceS) / pacePct)
          : null;
      return { seconds, sessions: sessions.length, leftS };
    },
  };
}

export type ReadingStats = ReturnType<typeof createReadingStats>;

/** "2 h 5 min", "12 min", "under a minute". */
export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  if (minutes < 1) return seconds > 0 ? 'under a minute' : '0 min';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (!h) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}
