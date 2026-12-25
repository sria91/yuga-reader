import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { createLibrary } from '../../library/library.ts';
import { addDays, localDay } from '../../library/readingStats.ts';
import { createFakeLibraryPlatform } from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { StatsScreen } from './StatsScreen.tsx';

async function setup() {
  const platform = await createFakeLibraryPlatform(
    { emma: { title: 'Emma' }, pride: { title: 'Pride and Prejudice' } },
    { 'emma.epub': 'emma', 'pride.epub': 'pride' },
  );
  const library = createLibrary(platform);
  await library.scan();
  const books = await library.listBooks({ sort: 'title' });
  return { platform, library, emma: books[0]!.id, pride: books[1]!.id };
}

describe('StatsScreen', () => {
  it('says when nothing has been read yet', async () => {
    const { platform } = await setup();
    await renderWithProviders(<StatsScreen onClose={() => {}} />, platform);
    expect(await screen.findByText(/Nothing read yet/)).toBeInTheDocument();
    expect(screen.getByText('No books finished yet.')).toBeInTheDocument();
  });

  it('shows reading time, the streak, the last 30 days and books finished', async () => {
    const { platform, library, emma, pride } = await setup();
    const today = localDay(new Date());
    let n = 0;
    for (const [day, activeS] of [
      [today, 25 * 60],
      [addDays(today, -1), 10 * 60],
      [addDays(today, -2), 5 * 60],
    ] as const) {
      await library.stats.record({
        id: `00000000-0000-7000-8000-00000000000${++n}`,
        bookId: emma,
        day,
        startedAt: new Date().toISOString(),
        endedAt: new Date().toISOString(),
        activeS,
        startPct: null,
        endPct: null,
      });
    }
    await library.markBooks([pride], 'finished');
    const onClose = vi.fn();
    await renderWithProviders(<StatsScreen onClose={onClose} />, platform);

    const time = await screen.findByRole('region', { name: 'Reading time' });
    expect(within(time).getByText('Today').nextSibling).toHaveTextContent('25 min');
    expect(within(time).getByText('Last 7 days').nextSibling).toHaveTextContent('40 min');
    expect(within(time).getByText('Streak').nextSibling).toHaveTextContent('3 days');
    expect(within(time).getByText('Longest 3 days')).toBeInTheDocument();
    expect(screen.getAllByTestId('chart-day')).toHaveLength(30);

    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Today25 min');
    const finished = screen.getByRole('region', { name: /Finished this year/ });
    expect(within(finished).getByText('Pride and Prejudice')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Library' }));
    expect(onClose).toHaveBeenCalled();
  });
});
