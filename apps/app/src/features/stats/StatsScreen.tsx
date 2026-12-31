import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { formatDuration, type DayTotal, type StatsSummary } from '../../library/readingStats.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { BackIcon } from '../reader/HeaderIcons.tsx';
import { useBack } from '../../components/useBack.ts';

const buttonClass =
  'inline-flex items-center gap-1 rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium dark:border-stone-600';

/** "17 May" in the reader's own way of writing dates. */
const dayLabel = (day: string, options: Intl.DateTimeFormatOptions = {}) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    ...options,
  });
};

const days = (n: number) => (n === 1 ? '1 day' : `${n} days`);

/** Reading time and streak, the last 30 days, and books finished this year (ADR-0011). */
export function StatsScreen({ onClose }: { onClose: () => void }) {
  useBack(onClose, 'screen');
  const library = useLibrary();
  const { data: stats, error } = useQuery({
    queryKey: ['reading-stats'],
    queryFn: () => library.stats.summary(),
    staleTime: 0,
  });

  return (
    <div className="flex min-h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex items-center gap-3 border-b border-stone-200 px-6 py-4 dark:border-stone-700">
        <button type="button" className={buttonClass} onClick={onClose}>
          <BackIcon className="h-4 w-4" />
          Library
        </button>
        <h1 className="text-xl font-semibold">Reading statistics</h1>
      </header>

      <main className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-6 py-6">
        {error && (
          <p role="alert" className="text-sm text-red-700 dark:text-red-400">
            Could not load the statistics: {error.message}
          </p>
        )}
        {stats && <Summary stats={stats} />}
      </main>
    </div>
  );
}

function Summary({ stats }: { stats: StatsSummary }) {
  const { streak } = stats;
  const nothingYet = stats.yearS === 0 && stats.days.every((d) => d.seconds === 0);
  return (
    <>
      {nothingYet && (
        <p className="text-sm text-stone-600 dark:text-stone-300">
          Nothing read yet. Open a book, and the time you spend reading shows here.
        </p>
      )}
      <section aria-label="Reading time" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Tile label="Today" value={formatDuration(stats.todayS)} />
        <Tile label="Last 7 days" value={formatDuration(stats.weekS)} />
        <Tile label="This year" value={formatDuration(stats.yearS)} />
        <Tile
          label="Streak"
          value={days(streak.current)}
          note={
            streak.current > 0 && !streak.readToday
              ? 'Read today to keep it going'
              : `Longest ${days(streak.longest)}`
          }
        />
      </section>

      <DailyChart days={stats.days} />

      <section aria-labelledby="finished-heading">
        <h2 id="finished-heading" className="mb-2 text-base font-semibold">
          Finished this year
          <span className="ml-2 text-sm font-normal text-stone-500 dark:text-stone-400">
            {stats.finished.length}
          </span>
        </h2>
        {stats.finished.length === 0 ? (
          <p className="text-sm text-stone-600 dark:text-stone-300">No books finished yet.</p>
        ) : (
          <ol className="divide-y divide-stone-200 dark:divide-stone-700">
            {stats.finished.map((book) => (
              <li key={book.id} className="flex items-baseline justify-between gap-4 py-2 text-sm">
                <span className="min-w-0 truncate">{book.title}</span>
                <span className="shrink-0 text-stone-500 tabular-nums dark:text-stone-400">
                  {new Date(book.finishedAt).toLocaleDateString(undefined, {
                    day: 'numeric',
                    month: 'short',
                  })}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
    </>
  );
}

function Tile({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-stone-200 px-4 py-3 dark:border-stone-700">
      <p className="text-xs text-stone-500 dark:text-stone-400">{label}</p>
      <p className="mt-1 text-lg font-semibold tabular-nums">{value}</p>
      {note && <p className="mt-0.5 text-xs text-stone-500 dark:text-stone-400">{note}</p>}
    </div>
  );
}

/**
 * Minutes read on each of the last 30 days, as bars on one scale. Hovering
 * a day shows its figure; the same figures are in a table below.
 */
function DailyChart({ days: data }: { days: DayTotal[] }) {
  const [hovered, setHovered] = useState<DayTotal | null>(null);
  const max = Math.max(...data.map((d) => d.seconds), 0);
  // The scale tops out at a round number of minutes, at least 10.
  const top = Math.max(10, Math.ceil(max / 60 / 10) * 10) * 60;
  const first = data[0];
  const last = data.at(-1);

  return (
    <section aria-labelledby="daily-heading">
      <h2 id="daily-heading" className="mb-3 text-base font-semibold">
        Last 30 days
      </h2>
      <figure className="[--bar:#257de0] dark:[--bar:#338ced]">
        <div className="flex gap-2">
          <div
            aria-hidden="true"
            className="flex w-14 shrink-0 flex-col justify-between text-right text-xs text-stone-500 tabular-nums dark:text-stone-400"
          >
            <span className="-translate-y-1/2">{formatDuration(top)}</span>
            <span className="translate-y-1/2">0</span>
          </div>
          <div
            aria-hidden="true"
            className="relative flex h-40 flex-1 items-end gap-0.5 border-t border-b border-dashed border-t-stone-200 border-b-stone-300 dark:border-t-stone-700 dark:border-b-stone-600"
            onMouseLeave={() => setHovered(null)}
          >
            {data.map((d) => (
              <div
                key={d.day}
                data-testid="chart-day"
                className="flex h-full flex-1 items-end"
                onMouseEnter={() => setHovered(d)}
              >
                <div
                  className="w-full rounded-t bg-(--bar)"
                  style={{ height: `${(d.seconds / top) * 100}%` }}
                />
              </div>
            ))}
            {hovered && (
              <p className="pointer-events-none absolute top-1 left-1/2 -translate-x-1/2 rounded-md bg-stone-800 px-2 py-1 text-xs whitespace-nowrap text-white shadow">
                {dayLabel(hovered.day, { weekday: 'short' })}: {formatDuration(hovered.seconds)}
              </p>
            )}
          </div>
        </div>
        <div
          aria-hidden="true"
          className="mt-1 ml-16 flex justify-between text-xs text-stone-500 dark:text-stone-400"
        >
          <span>{first && dayLabel(first.day)}</span>
          <span>Today</span>
        </div>
        <figcaption className="mt-3">
          <details className="text-sm">
            <summary className="cursor-pointer text-stone-600 dark:text-stone-300">
              Show as a table
            </summary>
            <table className="mt-2 w-full max-w-xs text-left text-sm">
              <thead>
                <tr className="text-stone-500 dark:text-stone-400">
                  <th className="py-1 font-medium">Day</th>
                  <th className="py-1 text-right font-medium">Time read</th>
                </tr>
              </thead>
              <tbody>
                {[...data].reverse().map((d) => (
                  <tr key={d.day}>
                    <td className="py-0.5">
                      {d === last ? 'Today' : dayLabel(d.day, { weekday: 'short' })}
                    </td>
                    <td className="py-0.5 text-right tabular-nums">{formatDuration(d.seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </figcaption>
      </figure>
    </section>
  );
}
