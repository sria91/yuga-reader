import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReaderController, ReaderEvents, RelocateEvent } from '@yuga/reader';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createLibrary } from '../../library/library.ts';
import { createFakePlatform, fakeFile } from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { ReaderScreen } from './ReaderScreen.tsx';

const fake = vi.hoisted(() => ({
  opened: [] as { bytes: Uint8Array; startAt: string | undefined }[],
  relocate: null as ((e: RelocateEvent) => void) | null,
  goTo: [] as string[],
  destroyed: 0,
}));

vi.mock('@yuga/reader', () => ({
  createReader: async (): Promise<ReaderController> => ({
    async open(bytes, options) {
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
    applySettings: () => {},
    on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]) {
      if (event === 'relocate') fake.relocate = handler as (e: RelocateEvent) => void;
      return () => {};
    },
    destroy: () => void fake.destroyed++,
  }),
}));

async function setup() {
  const platform = await createFakePlatform({ emma: { title: 'Emma' } });
  const library = createLibrary(platform);
  const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
  const bookId = r!.status === 'imported' ? r!.bookId : '';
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
    fake.goTo = [];
    fake.destroyed = 0;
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
});
