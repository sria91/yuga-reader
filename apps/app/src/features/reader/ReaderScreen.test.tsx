import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReaderController, ReaderEvents, RelocateEvent } from '@yuga/reader';
import { defaultReaderSettings } from '@yuga/reader';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLibrary } from '../../library/library.ts';
import { createFakeLibraryPlatform } from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { ReaderScreen } from './ReaderScreen.tsx';

const fake = vi.hoisted(() => ({
  opened: [] as { bytes: Uint8Array; startAt: string | undefined }[],
  relocate: null as ((e: RelocateEvent) => void) | null,
  externalLink: null as ((url: string) => void) | null,
  goTo: [] as string[],
  destroyed: 0,
  /** Every call to applySettings and open, in order, to check sequencing. */
  calls: [] as string[],
  applied: [] as Record<string, unknown>[],
}));

vi.mock('@yuga/reader', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@yuga/reader')>()),
  createReader: async (): Promise<ReaderController> => ({
    async open(bytes, options) {
      fake.calls.push('open');
      fake.opened.push({ bytes: new Uint8Array(bytes as ArrayBuffer), startAt: options?.startAt });
      return {
        toc: [
          { label: 'Chapter One', href: 'ch1.xhtml', children: [] },
          { label: 'Chapter Two', href: 'ch2.xhtml', children: [] },
        ],
        layout: 'reflowable',
      };
    },
    next: async () => {},
    prev: async () => {},
    goTo: async (t) => void fake.goTo.push(t),
    goToFraction: async () => {},
    applySettings: (s) => {
      fake.calls.push('applySettings');
      fake.applied.push({ ...s });
    },
    on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]) {
      if (event === 'relocate') fake.relocate = handler as (e: RelocateEvent) => void;
      if (event === 'external-link') fake.externalLink = handler as (url: string) => void;
      return () => {};
    },
    destroy: () => void fake.destroyed++,
  }),
}));

async function setup() {
  const platform = await createFakeLibraryPlatform(
    { emma: { title: 'Emma' } },
    { 'emma.epub': 'emma' },
  );
  const library = createLibrary(platform);
  await library.scan();
  const [book] = await library.listBooks();
  const bookId = book!.id;
  return { platform, library, bookId };
}

const relocate = (cfi: string, fraction: number) =>
  act(() =>
    fake.relocate!({
      cfi: cfi as never,
      fraction,
      tocItem: { label: 'Chapter Two', href: 'ch2.xhtml' },
    }),
  );

describe('ReaderScreen', () => {
  beforeEach(() => {
    fake.opened = [];
    fake.relocate = null;
    fake.externalLink = null;
    fake.goTo = [];
    fake.destroyed = 0;
    fake.calls = [];
    fake.applied = [];
  });
  afterEach(() => vi.useRealTimers());

  it('opens the stored book at the start the first time', async () => {
    const { platform, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    expect(await screen.findByRole('heading', { name: 'Emma' })).toBeInTheDocument();
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
    expect(new TextDecoder().decode(fake.opened[0]!.bytes)).toBe('emma');
    expect(fake.opened[0]!.startAt).toBeUndefined();
  });

  it('reopens at the saved position', async () => {
    const { platform, library, bookId } = await setup();
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.4 });
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
    expect(fake.opened[0]!.startAt).toBe('epubcfi(/6/4!/4/2/1:0)');
  });

  it('shows progress and saves the position after a pause', async () => {
    const { platform, library, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.relocate).not.toBeNull());
    relocate('epubcfi(/6/6!/4/2/1:0)', 0.25);
    expect(screen.getByTestId('reader-progress')).toHaveTextContent('25%');
    expect(screen.getByText(/Chapter Two/)).toBeInTheDocument();
    await vi.waitFor(async () =>
      expect(await library.getReadingState(bookId)).toMatchObject({
        cfi: 'epubcfi(/6/6!/4/2/1:0)',
        progressPct: 25,
      }),
    );
  });

  it('saves the latest position immediately when closed', async () => {
    const { platform, library, bookId } = await setup();
    const { unmount } = await renderWithProviders(
      <ReaderScreen bookId={bookId} onClose={() => {}} />,
      platform,
    );
    await vi.waitFor(() => expect(fake.relocate).not.toBeNull());
    relocate('epubcfi(/6/8!/4/2/1:0)', 0.5);
    unmount();
    expect(fake.destroyed).toBe(1);
    await vi.waitFor(async () =>
      expect(await library.getReadingState(bookId)).toMatchObject({
        cfi: 'epubcfi(/6/8!/4/2/1:0)',
      }),
    );
  });

  it('navigates from the table of contents', async () => {
    const { platform, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    const contents = await screen.findByRole('button', { name: 'Contents' });
    await vi.waitFor(() => expect(contents).toBeEnabled());
    await userEvent.click(contents);
    await userEvent.click(screen.getByRole('button', { name: 'Chapter Two' }));
    expect(fake.goTo).toEqual(['ch2.xhtml']);
    expect(screen.queryByRole('navigation', { name: 'Table of contents' })).toBeNull();
  });

  it('goes back to the library', async () => {
    const { platform, bookId } = await setup();
    const onClose = vi.fn();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={onClose} />, platform);
    await userEvent.click(await screen.findByRole('button', { name: '← Library' }));
    expect(onClose).toHaveBeenCalled();
  });

  it('applies saved settings before the book renders', async () => {
    const { platform, library, bookId } = await setup();
    await library.saveReaderSettings({ ...defaultReaderSettings, theme: 'dark', fontScale: 140 });
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
    expect(fake.calls.slice(0, 2)).toEqual(['applySettings', 'open']);
    expect(fake.applied[0]).toMatchObject({ theme: 'dark', fontScale: 140 });
    expect(document.querySelector('[data-theme]')).toHaveAttribute('data-theme', 'dark');
  });

  it('applies changes live and saves them', async () => {
    const { platform, library, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));

    await userEvent.click(screen.getByRole('button', { name: 'Reading settings' }));
    const panel = screen.getByRole('region', { name: 'Reading settings' });
    await userEvent.click(within(panel).getByRole('radio', { name: 'Sepia' }));
    await userEvent.click(within(panel).getByRole('button', { name: 'Larger text' }));
    await userEvent.click(within(panel).getByRole('radio', { name: 'Scroll' }));

    expect(fake.applied.at(-1)).toMatchObject({ theme: 'sepia', fontScale: 110, flow: 'scrolled' });
    expect(within(panel).getByRole('group', { name: 'Text size' })).toHaveTextContent('110%');
    expect(document.querySelector('[data-theme]')).toHaveAttribute('data-theme', 'sepia');
    await vi.waitFor(async () =>
      expect(await library.getReaderSettings()).toMatchObject({
        theme: 'sepia',
        fontScale: 110,
        flow: 'scrolled',
      }),
    );
  });

  it('stops steppers at their limits and closes with Escape', async () => {
    const { platform, library, bookId } = await setup();
    await library.saveReaderSettings({ ...defaultReaderSettings, fontScale: 240 });
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
    await userEvent.click(screen.getByRole('button', { name: 'Reading settings' }));
    const larger = screen.getByRole('button', { name: 'Larger text' });
    await userEvent.click(larger);
    expect(larger).toBeDisabled();
    expect(screen.getByRole('group', { name: 'Text size' })).toHaveTextContent('250%');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Reading settings' })).toBeNull();
  });

  it('asks before opening an external link, showing the real address', async () => {
    const { platform, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.externalLink).not.toBeNull());
    act(() => fake.externalLink!('https://example.com/errata'));

    const dialog = screen.getByRole('alertdialog', { name: 'Open this link in your browser?' });
    expect(dialog).toHaveTextContent('https://example.com/errata');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(platform.opened).toEqual([]);

    act(() => fake.externalLink!('https://example.com/errata'));
    await userEvent.click(screen.getByRole('button', { name: 'Open link' }));
    expect(platform.opened).toEqual(['https://example.com/errata']);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('offers email links as mail and closes with Escape', async () => {
    const { platform, bookId } = await setup();
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.externalLink).not.toBeNull());
    act(() => fake.externalLink!('mailto:author@example.com'));
    const dialog = screen.getByRole('alertdialog', { name: 'Write an email?' });
    expect(dialog).toHaveTextContent('author@example.com');
    expect(within(dialog).getByRole('button', { name: 'Open mail' })).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(platform.opened).toEqual([]);
  });

  it('keeps the dialog open with the reason if the link cannot be opened', async () => {
    const { platform, bookId } = await setup();
    platform.openExternal = async () => {
      throw new Error('no browser');
    };
    await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
    await vi.waitFor(() => expect(fake.externalLink).not.toBeNull());
    act(() => fake.externalLink!('https://example.com/'));
    await userEvent.click(screen.getByRole('button', { name: 'Open link' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not open it: no browser');
  });
});
