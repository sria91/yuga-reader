import { describe, expect, it } from 'vitest';
import type { ReadingSession } from '../../library/readingStats.ts';
import { createReadingTimer, IDLE_MS } from './readingTimer.ts';

const MIN = 60_000;

function setup(start = new Date(2026, 5, 1, 9, 0).getTime()) {
  let t = start;
  let n = 0;
  const saved: ReadingSession[] = [];
  const timer = createReadingTimer({
    bookId: 'b1',
    save: (s) => saved.push(s),
    newId: () => `s${++n}`,
    now: () => t,
  });
  const wait = (ms: number) => (t += ms);
  /** Each session's last saved state. */
  const sessions = () => [...new Map(saved.map((s) => [s.id, s])).values()];
  return { timer, wait, saved, sessions };
}

describe('reading timer', () => {
  it('counts the time between page turns, and up to closing', () => {
    const { timer, wait, sessions } = setup();
    timer.activity(0.1);
    wait(2 * MIN);
    timer.activity(0.11);
    wait(3 * MIN);
    timer.activity(0.12);
    wait(1 * MIN);
    timer.pause();
    expect(sessions()).toEqual([
      expect.objectContaining({
        id: 's1',
        bookId: 'b1',
        day: '2026-06-01',
        activeS: 6 * 60,
        startPct: 10,
        endPct: 12,
      }),
    ]);
  });

  it('leaves an idle spell out and starts a new session after it', () => {
    const { timer, wait, sessions } = setup();
    timer.activity(0.1);
    wait(2 * MIN);
    timer.activity(0.11);
    wait(IDLE_MS + 1);
    timer.activity(0.11);
    wait(1 * MIN);
    timer.pause();
    expect(sessions().map((s) => [s.id, s.activeS])).toEqual([
      ['s1', 120],
      ['s2', 60],
    ]);
  });

  it('counts nothing while hidden, and a short absence keeps the session', () => {
    const { timer, wait, sessions } = setup();
    timer.activity(0.1);
    wait(1 * MIN);
    timer.pause();
    wait(2 * MIN);
    timer.activity();
    wait(1 * MIN);
    timer.pause();
    wait(IDLE_MS + 1);
    timer.activity();
    wait(1 * MIN);
    timer.pause();
    expect(sessions().map((s) => [s.id, s.activeS])).toEqual([
      ['s1', 120],
      ['s2', 60],
    ]);
  });

  it('closing a book left open for long counts nothing past the idle limit', () => {
    const { timer, wait, saved } = setup();
    timer.activity(0.5);
    wait(30 * MIN);
    timer.pause();
    expect(saved).toEqual([]);
  });

  it('starts a new session at local midnight', () => {
    const { timer, wait, sessions } = setup(new Date(2026, 5, 1, 23, 58).getTime());
    timer.activity(0.2);
    wait(1 * MIN);
    timer.activity(0.21);
    wait(2 * MIN);
    timer.activity(0.22);
    wait(1 * MIN);
    timer.pause();
    expect(sessions().map((s) => [s.day, s.activeS, s.startPct])).toEqual([
      ['2026-06-01', 180, 20],
      ['2026-06-02', 60, 22],
    ]);
  });

  it('saves only when there is something new', () => {
    const { timer, wait, saved } = setup();
    timer.activity(0.1);
    timer.flush();
    expect(saved).toEqual([]);
    wait(MIN);
    timer.activity(0.1);
    timer.flush();
    timer.flush();
    expect(saved).toHaveLength(1);
  });
});
