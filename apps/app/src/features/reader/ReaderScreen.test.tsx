import { act, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  ReaderAnnotation,
  ReaderController,
  ReaderEvents,
  RelocateEvent,
  SearchUpdate,
  SpeechBlock,
} from '@yuga/reader';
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
  /** What the reader was last given to draw. */
  drawn: [] as ReaderAnnotation[],
  selectionCleared: 0,
  handlers: {} as Partial<ReaderEvents>,
  /** What the next search yields, and the searches asked for. */
  searchUpdates: [] as SearchUpdate[],
  searched: [] as string[],
  searchCleared: 0,
  /** The book read aloud, a block at a time; where it is; marks shown. */
  book: [] as SpeechBlock[],
  at: -1,
  marks: [] as string[],
  speechStopped: 0,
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
        format: 'epub',
      };
    },
    next: async () => {},
    prev: async () => {},
    goTo: async (t) => void fake.goTo.push(t),
    goToFraction: async () => {},
    goToPage: async (p) => void fake.goTo.push(`page ${p}`),
    zoom: () => 100,
    applySettings: (s) => {
      fake.calls.push('applySettings');
      fake.applied.push({ ...s });
    },
    setAnnotations: (list) => void (fake.drawn = list),
    clearSelection: () => void fake.selectionCleared++,
    async *search(query) {
      fake.searched.push(query);
      yield* fake.searchUpdates;
    },
    clearSearch: () => void fake.searchCleared++,
    speech: {
      start: async () => fake.book[(fake.at = 0)] ?? null,
      resume: async () => fake.book[fake.at] ?? null,
      next: async () => fake.book[++fake.at] ?? null,
      prev: async () => fake.book[(fake.at = Math.max(0, fake.at - 1))] ?? null,
      mark: (name) => void fake.marks.push(name),
      stop: () => void fake.speechStopped++,
    },
    on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]) {
      fake.handlers[event] = handler;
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
    fake.drawn = [];
    fake.selectionCleared = 0;
    fake.handlers = {};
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

  it('counts the reading time between page turns, and shows it with the time left', async () => {
    const { platform, library, bookId } = await setup();
    let t = new Date(2026, 5, 1, 9).getTime();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => t);
    try {
      const { unmount } = await renderWithProviders(
        <ReaderScreen bookId={bookId} onClose={() => {}} />,
        platform,
      );
      await vi.waitFor(() => expect(fake.relocate).not.toBeNull());
      relocate('epubcfi(/6/6!/4/2/1:0)', 0.1);
      t += 4 * 60_000;
      relocate('epubcfi(/6/8!/4/2/1:0)', 0.12);
      t += 4 * 60_000;
      relocate('epubcfi(/6/10!/4/2/1:0)', 0.14);
      unmount();
      await vi.waitFor(async () => {
        expect(await library.stats.book(bookId)).toMatchObject({ seconds: 480, sessions: 1 });
        expect(await library.getReadingState(bookId)).toMatchObject({ progressPct: 14 });
      });

      // 8 minutes for 4% of the book: 86% to go takes 172 minutes.
      await renderWithProviders(<ReaderScreen bookId={bookId} onClose={() => {}} />, platform);
      expect(await screen.findByTestId('reader-time-left')).toHaveTextContent('2 h 52 min left');
      await userEvent.click(await screen.findByRole('button', { name: 'Contents' }));
      expect(screen.getByTestId('book-stats')).toHaveTextContent(
        'Read for 8 min in 1 session · about 2 h 52 min left',
      );
    } finally {
      clock.mockRestore();
    }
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
    await userEvent.click(await screen.findByRole('button', { name: 'Library' }));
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

const RECT = { left: 100, top: 200, width: 80, height: 20 };
const HIGHLIGHT_CFI = 'epubcfi(/6/4!/4/10,/1:0,/1:22)';

async function openReader() {
  const env = await setup();
  await renderWithProviders(<ReaderScreen bookId={env.bookId} onClose={() => {}} />, env.platform);
  await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
  await screen.findByRole('button', { name: 'Notes' });
  return env;
}

const select = (text: string, cfi = HIGHLIGHT_CFI) =>
  act(() => fake.handlers.selection!({ cfi: cfi as never, text, rect: RECT }));

describe('annotations in the reader', () => {
  beforeEach(() => {
    fake.opened = [];
    fake.relocate = null;
    fake.drawn = [];
    fake.selectionCleared = 0;
    fake.handlers = {};
  });

  it('highlights selected text in the colour chosen, and lists it', async () => {
    const user = userEvent.setup();
    const { library, bookId } = await openReader();
    select('handsome, clever, and rich');
    const toolbar = screen.getByRole('toolbar', { name: 'Selected text' });
    await user.click(within(toolbar).getByRole('button', { name: 'Green highlight' }));

    await vi.waitFor(() => expect(fake.drawn).toHaveLength(1));
    expect(fake.drawn[0]).toMatchObject({ cfi: HIGHLIGHT_CFI, style: 'green' });
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(fake.selectionCleared).toBeGreaterThan(0);
    const [saved] = await library.annotations.list(bookId);
    expect(saved).toMatchObject({ kind: 'highlight', text: 'handsome, clever, and rich' });

    await user.click(screen.getByRole('button', { name: 'Notes' }));
    const panel = screen.getByRole('region', { name: 'Notes and highlights' });
    await user.click(within(panel).getByRole('button', { name: /^handsome, clever/ }));
    expect(fake.goTo).toEqual([HIGHLIGHT_CFI]);
  });

  it('adds a note to selected text, highlighting it', async () => {
    const user = userEvent.setup();
    const { library, bookId } = await openReader();
    select('Emma Woodhouse');
    await user.click(screen.getByRole('button', { name: 'Note' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a note' });
    expect(within(dialog).getByText('Emma Woodhouse')).toBeInTheDocument();
    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'The heroine');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [saved] = await library.annotations.list(bookId);
    expect(saved).toMatchObject({ style: 'yellow', note: 'The heroine' });
    await user.click(screen.getByRole('button', { name: 'Notes' }));
    expect(screen.getByText('The heroine')).toBeInTheDocument();
  });

  it('layers styles on a tapped passage, annotates it and deletes it', async () => {
    const user = userEvent.setup();
    const { library, bookId } = await openReader();
    select('Emma Woodhouse');
    await user.click(screen.getByRole('button', { name: 'Yellow highlight' }));
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(1));
    const tap = () =>
      act(() =>
        fake.handlers['annotation-click']!(
          fake.drawn.map((a) => a.id),
          RECT,
        ),
      );
    const pressed = (toolbar: HTMLElement, name: string) =>
      within(toolbar).getByRole('button', { name }).getAttribute('aria-pressed');

    // A colour and an underline more: all three drawn at the passage.
    tap();
    let toolbar = screen.getByRole('toolbar', { name: 'Highlight' });
    expect(pressed(toolbar, 'Yellow highlight')).toBe('true');
    expect(pressed(toolbar, 'Blue highlight')).toBe('false');
    await user.click(within(toolbar).getByRole('button', { name: 'Blue highlight' }));
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(2));
    tap();
    await user.click(screen.getByRole('button', { name: 'Underline' }));
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(3));
    expect(new Set(fake.drawn.map((a) => a.cfi))).toEqual(new Set([HIGHLIGHT_CFI]));
    expect(fake.drawn.map((a) => a.style).sort()).toEqual(['blue', 'underline', 'yellow']);

    tap();
    await user.click(screen.getByRole('button', { name: 'Note' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a note' });
    await user.type(within(dialog).getByRole('textbox'), 'Handsome, clever and rich');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await vi.waitFor(async () =>
      expect((await library.annotations.list(bookId)).some((a) => a.note)).toBe(true),
    );

    // Taking off the style that holds the note keeps the note on the passage.
    const holder = (await library.annotations.list(bookId)).find((a) => a.note)!;
    tap();
    toolbar = screen.getByRole('toolbar', { name: 'Highlight' });
    await user.click(
      within(toolbar).getByRole('button', {
        name: holder.style === 'underline' ? 'Underline' : /^Yellow/,
      }),
    );
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(2));
    const left = await library.annotations.list(bookId);
    expect(left.filter((a) => a.note).map((a) => a.note)).toEqual(['Handsome, clever and rich']);

    // One entry in the panel for the passage, with its swatches.
    await user.click(screen.getByRole('button', { name: 'Notes' }));
    const panel = screen.getByRole('region', { name: 'Notes and highlights' });
    expect(within(panel).getAllByRole('listitem')).toHaveLength(1);
    await user.keyboard('{Escape}');

    tap();
    toolbar = screen.getByRole('toolbar', { name: 'Highlight' });
    await user.click(within(toolbar).getByRole('button', { name: 'Delete' }));
    await vi.waitFor(() => expect(fake.drawn).toEqual([]));
    expect(await library.annotations.list(bookId)).toEqual([]);
  });

  it('bookmarks the page shown, and unbookmarks it', async () => {
    const user = userEvent.setup();
    const { library, bookId } = await openReader();
    act(() =>
      fake.relocate!({
        cfi: 'epubcfi(/6/4!/4,/2/1:0,/8/1:20)' as never,
        fraction: 0.1,
        text: 'Chapter One. Emma Woodhouse',
      }),
    );
    const bookmark = screen.getByRole('button', { name: 'Bookmark this page' });
    expect(bookmark).toHaveAttribute('aria-pressed', 'false');
    await user.click(bookmark);
    await vi.waitFor(() => expect(bookmark).toHaveAttribute('aria-pressed', 'true'));
    const [saved] = await library.annotations.list(bookId);
    expect(saved).toMatchObject({
      kind: 'bookmark',
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      text: 'Chapter One. Emma Woodhouse',
    });
    // Bookmarks are listed, never drawn.
    expect(fake.drawn).toEqual([]);

    await user.click(bookmark);
    await vi.waitFor(() => expect(bookmark).toHaveAttribute('aria-pressed', 'false'));
    expect(await library.annotations.list(bookId)).toEqual([]);
  });

  it('keeps the CFI the reader re-anchored a highlight at', async () => {
    const user = userEvent.setup();
    const { library, bookId } = await openReader();
    select('Emma Woodhouse');
    await user.click(screen.getByRole('button', { name: 'Pink highlight' }));
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(1));
    const moved = 'epubcfi(/6/4!/4/12,/1:3,/1:17)';
    act(() => fake.handlers['annotation-moved']!(fake.drawn[0]!.id, moved as never));
    await vi.waitFor(async () =>
      expect((await library.annotations.list(bookId))[0]?.cfi).toBe(moved),
    );
  });

  it('looks up and translates selected text with the platform’s services', async () => {
    const user = userEvent.setup();
    const { platform } = await openReader();
    select('rich');
    await user.click(
      within(screen.getByRole('toolbar', { name: 'Selected text' })).getByRole('button', {
        name: 'Look up',
      }),
    );
    expect(screen.queryByRole('toolbar')).toBeNull();
    select('handsome, clever, and rich');
    await user.click(screen.getByRole('button', { name: 'Translate' }));
    expect(platform.services).toEqual(['lookUp: rich', 'translate: handsome, clever, and rich']);
  });

  it('offers no Look up for a passage, and says if a service fails', async () => {
    const user = userEvent.setup();
    const { platform } = await openReader();
    platform.translate = async () => {
      throw new Error('No translator');
    };
    select('word '.repeat(30));
    const toolbar = screen.getByRole('toolbar', { name: 'Selected text' });
    expect(within(toolbar).queryByRole('button', { name: 'Look up' })).toBeNull();
    await user.click(within(toolbar).getByRole('button', { name: 'Translate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not translate the text: No translator',
    );
  });

  it('keeps the toolbar through a relocate to the same page, not to another', async () => {
    await openReader();
    const page = (cfi: string) => act(() => fake.relocate!({ cfi: cfi as never, fraction: 0.1 }));
    page('epubcfi(/6/4!/4,/2/1:0,/8/1:20)');
    select('rich');
    // A touch screen snaps the page into place as the long press ends.
    page('epubcfi(/6/4!/4,/2/1:0,/8/1:20)');
    expect(screen.getByRole('toolbar', { name: 'Selected text' })).toBeInTheDocument();
    page('epubcfi(/6/4!/4,/10/1:0,/16/1:20)');
    expect(screen.queryByRole('toolbar')).toBeNull();
  });

  it('exports the book’s annotations, or copies them as Markdown', async () => {
    const user = userEvent.setup();
    const { platform } = await openReader();
    select('handsome, clever, and rich');
    await user.click(screen.getByRole('button', { name: 'Pink highlight' }));
    await vi.waitFor(() => expect(fake.drawn).toHaveLength(1));

    await user.click(screen.getByRole('button', { name: 'Notes' }));
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('menuitem', { name: 'Export as Markdown…' }));
    await vi.waitFor(() => expect(platform.exported).toHaveLength(1));
    expect(platform.exported[0]).toMatchObject({ name: 'Emma.md', mime: 'text/markdown' });
    expect(platform.exported[0]!.text).toContain('> handsome, clever, and rich\n\n*Pink*');
    expect(await screen.findByRole('status')).toHaveTextContent('Exported as Markdown');

    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await user.click(screen.getByRole('button', { name: 'Export' }));
    await user.click(screen.getByRole('menuitem', { name: 'Copy as Markdown' }));
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0]![0]).toMatch(/^# Emma\n/);
  });

  it('draws the book’s highlights when it opens', async () => {
    const env = await setup();
    await env.library.annotations.addHighlight(env.bookId, {
      cfi: HIGHLIGHT_CFI,
      text: 'Emma',
      style: 'blue',
    });
    await env.library.annotations.addBookmark(env.bookId, {
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      text: 'Page',
    });
    await renderWithProviders(
      <ReaderScreen bookId={env.bookId} onClose={() => {}} />,
      env.platform,
    );
    await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
    expect(fake.drawn.map((a) => [a.text, a.style])).toEqual([['Emma', 'blue']]);
  });
});

const match = (cfi: string, pre: string, word: string, post: string) => ({
  cfi: cfi as never,
  excerpt: { pre, match: word, post },
});

describe('search in the reader', () => {
  beforeEach(() => {
    fake.opened = [];
    fake.goTo = [];
    fake.handlers = {};
    fake.searched = [];
    fake.searchCleared = 0;
    fake.searchUpdates = [
      { kind: 'progress', fraction: 0.5 },
      {
        kind: 'matches',
        chapter: 'Chapter One',
        matches: [
          match('epubcfi(/6/4!/4/2,/1:0,/1:4)', 'Miss ', 'Emma', ' Woodhouse'),
          match('epubcfi(/6/4!/4/6,/1:3,/1:7)', 'and ', 'Emma', ' smiled'),
        ],
      },
      {
        kind: 'matches',
        chapter: 'Chapter Two',
        matches: [match('epubcfi(/6/6!/4/2,/1:0,/1:4)', '', 'Emma', ' was')],
      },
      { kind: 'progress', fraction: 1 },
    ];
  });

  const openSearch = async (user: ReturnType<typeof userEvent.setup>) => {
    const button = await screen.findByRole('button', { name: 'Search in book' });
    await vi.waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    return screen.getByRole('searchbox', { name: 'Search this book' });
  };

  it('lists matches by chapter, and goes to the one chosen keeping the marks', async () => {
    const user = userEvent.setup();
    await openReader();
    const input = await openSearch(user);
    expect(input).toHaveFocus();
    await user.type(input, 'Emma{Enter}');

    expect(fake.searched).toEqual(['Emma']);
    expect(await screen.findByRole('status')).toHaveTextContent('3 results');
    expect(screen.getByRole('heading', { name: 'Chapter One' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Chapter Two' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'and Emma smiled' }));
    expect(fake.goTo).toEqual(['epubcfi(/6/4!/4/6,/1:3,/1:7)']);
    expect(screen.queryByRole('searchbox')).toBeNull();
    expect(fake.searchCleared).toBe(0);

    // The results are still there when it opens again.
    await openSearch(user);
    expect(screen.getByRole('searchbox')).toHaveValue('Emma');
    expect(screen.getByRole('status')).toHaveTextContent('3 results');
  });

  it('says when nothing matches, and clears', async () => {
    const user = userEvent.setup();
    fake.searchUpdates = [{ kind: 'progress', fraction: 1 }];
    await openReader();
    await user.type(await openSearch(user), 'Zebra{Enter}');
    expect(await screen.findByRole('status')).toHaveTextContent('No results for “Zebra”');
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(fake.searchCleared).toBe(1);
    expect(screen.getByRole('searchbox')).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('opens with ⌘F or Ctrl+F and closes with Escape', async () => {
    const user = userEvent.setup();
    await openReader();
    await vi.waitFor(() =>
      expect(screen.getByRole('button', { name: 'Search in book' })).toBeEnabled(),
    );
    await user.keyboard('{Control>}f{/Control}');
    expect(screen.getByRole('searchbox', { name: 'Search this book' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('searchbox')).toBeNull();
    await user.keyboard('{Meta>}f{/Meta}');
    expect(screen.getByRole('searchbox')).toBeInTheDocument();
  });
});

describe('reading aloud', () => {
  const block = (lang: string, ...sentences: string[]): SpeechBlock => ({
    lang,
    segments: sentences.map((text, i) => ({ mark: String(i), text })),
  });

  beforeEach(() => {
    fake.opened = [];
    fake.handlers = {};
    fake.book = [block('en', 'Emma Woodhouse.', 'Handsome.'), block('en', 'She was rich.')];
    fake.at = -1;
    fake.marks = [];
    fake.speechStopped = 0;
  });

  const startReading = async () => {
    const user = userEvent.setup();
    const env = await openReader();
    const button = screen.getByRole('button', { name: 'Read aloud' });
    await vi.waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    return { user, ...env, button };
  };

  it('reads sentence by sentence, marking each, on through the book', async () => {
    const { platform, button } = await startReading();
    const speech = platform.speech;
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await vi.waitFor(() => expect(speech.spoken.map((s) => s.text)).toEqual(['Emma Woodhouse.']));
    expect(speech.spoken[0]).toMatchObject({ lang: 'en', rate: 1 });
    expect(fake.marks).toEqual(['0']);
    act(() => speech.finish());
    await vi.waitFor(() => expect(speech.spoken).toHaveLength(2));
    act(() => speech.finish());
    await vi.waitFor(() => expect(speech.spoken.at(-1)?.text).toBe('She was rich.'));
    expect(fake.marks).toEqual(['0', '1', '0']);

    // The end of the book: it stops, and the highlight goes.
    act(() => speech.finish());
    await vi.waitFor(() =>
      expect(screen.queryByRole('toolbar', { name: 'Read aloud' })).toBeNull(),
    );
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(fake.speechStopped).toBe(1);
  });

  it('pauses and resumes in the sentence, skips paragraphs and stops', async () => {
    const { user, platform } = await startReading();
    const speech = platform.speech;
    const bar = await screen.findByRole('toolbar', { name: 'Read aloud' });
    await vi.waitFor(() => expect(speech.speaking).toBe(true));

    await user.click(within(bar).getByRole('button', { name: 'Pause' }));
    expect(speech.speaking).toBe(false);
    await user.click(within(bar).getByRole('button', { name: 'Resume' }));
    await vi.waitFor(() =>
      expect(speech.spoken.map((s) => s.text)).toEqual(['Emma Woodhouse.', 'Emma Woodhouse.']),
    );

    await user.click(within(bar).getByRole('button', { name: 'Next paragraph' }));
    await vi.waitFor(() => expect(speech.spoken.at(-1)?.text).toBe('She was rich.'));

    await user.click(within(bar).getByRole('button', { name: 'Stop reading aloud' }));
    expect(screen.queryByRole('toolbar', { name: 'Read aloud' })).toBeNull();
    expect(speech.speaking).toBe(false);
    expect(fake.speechStopped).toBeGreaterThan(0);
  });

  it('changes speed from the next sentence, and keeps it', async () => {
    const { user, platform, library } = await startReading();
    const speech = platform.speech;
    await vi.waitFor(() => expect(speech.speaking).toBe(true));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Speed' }), '1.5');
    act(() => speech.finish());
    await vi.waitFor(() => expect(speech.spoken[1]).toMatchObject({ rate: 1.5 }));
    await vi.waitFor(async () => expect((await library.getReaderSettings()).speechRate).toBe(1.5));
  });

  it('says so, and stops, if the voice fails', async () => {
    const { platform } = await startReading();
    platform.speech.speak = async () => {
      throw new Error('No voice');
    };
    act(() => platform.speech.finish());
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not read aloud: No voice');
    expect(screen.queryByRole('toolbar', { name: 'Read aloud' })).toBeNull();
  });

  it('offers no Read aloud where nothing can speak', async () => {
    const env = await setup();
    env.platform.speech = null as never;
    await renderWithProviders(
      <ReaderScreen bookId={env.bookId} onClose={() => {}} />,
      env.platform,
    );
    await screen.findByRole('button', { name: 'Notes' });
    expect(screen.queryByRole('button', { name: 'Read aloud' })).toBeNull();
  });
});
