import { describe, expect, it } from 'vitest';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { createLibrary } from './library.ts';
import { addDays, formatDuration, streaks, type ReadingSession } from './readingStats.ts';

const BOOKS = { emma: { title: 'Emma' }, pride: { title: 'Pride and Prejudice' } };

async function setup() {
  const platform = await createFakeLibraryPlatform(BOOKS, {
    'emma.epub': 'emma',
    'pride.epub': 'pride',
  });
  const library = createLibrary(platform);
  await library.scan();
  const books = await library.listBooks({ sort: 'title' });
  const id = (title: string) => books.find((b) => b.title === title)!.id;
  return { library, platform, emma: id('Emma'), pride: id('Pride and Prejudice') };
}

let n = 0;
function session(bookId: string, day: string, activeS: number, pct?: [number, number]) {
  const id = `00000000-0000-7000-8000-${String(++n).padStart(12, '0')}`;
  return {
    id,
    bookId,
    day,
    startedAt: `${day}T10:00:00.000Z`,
    endedAt: `${day}T11:00:00.000Z`,
    activeS,
    startPct: pct?.[0] ?? null,
    endPct: pct?.[1] ?? null,
  } satisfies ReadingSession;
}

describe('reading statistics', () => {
  it('adds up time by day, week and year, and fills the last 30 days', async () => {
    const { library, emma, pride } = await setup();
    const now = new Date(2026, 5, 15, 20, 0);
    for (const s of [
      session(emma, '2026-06-15', 600),
      session(pride, '2026-06-15', 300),
      session(emma, '2026-06-10', 1200),
      session(emma, '2026-06-01', 60),
      session(emma, '2026-01-02', 3600),
      session(emma, '2025-12-31', 7200),
    ]) {
      await library.stats.record(s);
    }

    const summary = await library.stats.summary(now);
    expect(summary.todayS).toBe(900);
    expect(summary.weekS).toBe(2100);
    expect(summary.yearS).toBe(900 + 1200 + 60 + 3600);
    expect(summary.days).toHaveLength(30);
    expect(summary.days[0]).toEqual({ day: '2026-05-17', seconds: 0 });
    expect(summary.days.at(-1)).toEqual({ day: '2026-06-15', seconds: 900 });
    expect(summary.days.find((d) => d.day === '2026-06-10')?.seconds).toBe(1200);
  });

  it('saving a session again updates it, and keeps the book’s total', async () => {
    const { library, platform, emma } = await setup();
    await library.saveReadingPosition(emma, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.1 });
    const s = session(emma, '2026-06-15', 60, [10, 11]);
    await library.stats.record(s);
    await library.stats.record({ ...s, activeS: 600, endPct: 14 });
    await library.stats.record(session(emma, '2026-06-16', 0));

    expect(await library.stats.book(emma)).toMatchObject({ seconds: 600, sessions: 1 });
    const [state] = await platform.db.select('SELECT time_read_s FROM reading_state');
    expect(state).toEqual({ time_read_s: 600 });
  });

  it('keeps the streak through today, or yesterday if today isn’t read yet', async () => {
    const { library, emma } = await setup();
    for (const day of ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04']) {
      await library.stats.record(session(emma, day, 300));
    }
    // Too short to count for the streak.
    await library.stats.record(session(emma, '2026-06-05', 30));
    for (const day of ['2026-06-08', '2026-06-09']) {
      await library.stats.record(session(emma, day, 300));
    }

    expect((await library.stats.summary(new Date(2026, 5, 9, 12))).streak).toEqual({
      current: 2,
      longest: 4,
      readToday: true,
    });
    expect((await library.stats.summary(new Date(2026, 5, 10, 12))).streak).toEqual({
      current: 2,
      longest: 4,
      readToday: false,
    });
    expect((await library.stats.summary(new Date(2026, 5, 11, 12))).streak.current).toBe(0);
  });

  it('lists books finished this year, latest first, and forgets them when marked unread', async () => {
    const { library, emma, pride } = await setup();
    await library.saveReadingPosition(emma, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 1 });
    await library.markBooks([pride], 'finished');
    let { finished } = await library.stats.summary();
    expect(finished.map((f) => f.title).sort()).toEqual(['Emma', 'Pride and Prejudice']);
    expect(Date.parse(finished[0]!.finishedAt)).toBeGreaterThan(Date.now() - 60_000);

    await library.markBooks([emma], 'unread');
    ({ finished } = await library.stats.summary());
    expect(finished.map((f) => f.title)).toEqual(['Pride and Prejudice']);
    // Next year, last year's books are not this year's.
    expect(
      (await library.stats.summary(new Date(new Date().getFullYear() + 1, 0, 2))).finished,
    ).toEqual([]);
  });

  it('estimates the time left from the reading pace, leaving jumps out', async () => {
    const { library, emma } = await setup();
    await library.saveReadingPosition(emma, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.5 });
    expect((await library.stats.book(emma)).leftS).toBeNull();

    // 20 minutes for 10% of the book, then a jump of 30% in a minute.
    await library.stats.record(session(emma, '2026-06-01', 1200, [10, 20]));
    await library.stats.record(session(emma, '2026-06-02', 60, [20, 50]));
    expect(await library.stats.book(emma)).toEqual({
      seconds: 1260,
      sessions: 2,
      leftS: 50 * 120,
    });

    await library.markBooks([emma], 'finished');
    expect((await library.stats.book(emma)).leftS).toBeNull();
  });
});

describe('streaks', () => {
  it('finds the current and longest runs of days', () => {
    expect(streaks([], '2026-06-10')).toEqual({ current: 0, longest: 0, readToday: false });
    expect(streaks(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-03'], '2026-03-03')).toEqual(
      { current: 1, longest: 3, readToday: true },
    );
  });

  it('steps over month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('formatDuration', () => {
  it('writes hours and minutes', () => {
    expect(formatDuration(0)).toBe('0 min');
    expect(formatDuration(20)).toBe('under a minute');
    expect(formatDuration(12 * 60)).toBe('12 min');
    expect(formatDuration(2 * 3600)).toBe('2 h');
    expect(formatDuration(2 * 3600 + 5 * 60 + 10)).toBe('2 h 5 min');
  });
});
