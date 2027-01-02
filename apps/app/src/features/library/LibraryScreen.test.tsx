import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  calibreBook,
  createFakeLibraryPlatform,
  createFakePlatform,
  fakeThumbnail,
} from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { createLibrary } from '../../library/library.ts';
import { syncOnce } from '../../sync/engine.ts';
import { folderTransport } from '../../sync/folderTransport.ts';
import { memoryCloudFolder } from '../../test/memoryCloudFolder.ts';
import { LibraryScreen } from './LibraryScreen.tsx';

/** Renders the library and scans its folder, as pressing Rescan does. */
async function renderScanned(
  ui: React.ReactElement,
  platform: Awaited<ReturnType<typeof createFakeLibraryPlatform>>,
) {
  const rendered = await renderWithProviders(ui, platform);
  await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
  return rendered;
}

const EMMA = {
  emma: { title: 'Emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
  pride: { title: 'Pride and Prejudice' },
};

describe('LibraryScreen', () => {
  it('shows platform info from the adapter', async () => {
    await renderWithProviders(<LibraryScreen />);
    expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
    expect(await screen.findByText('desktop · testos · core 0.0.0-test')).toBeInTheDocument();
  });

  it('asks for a folder first, then scans it and shows its books', async () => {
    const platform = await createFakePlatform(EMMA);
    platform.source.put('Austen/emma.epub', 'emma');
    platform.source.put('broken.epub', 'garbage');
    await renderWithProviders(<LibraryScreen />, platform);

    await userEvent.click(await screen.findByRole('button', { name: 'Choose folder' }));

    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(screen.getByText('Jane Austen')).toBeInTheDocument();
    expect(screen.getByTestId('library-folder-name')).toHaveTextContent('Books');
    expect(screen.getByRole('status')).toHaveTextContent('1 book added · 1 couldn’t be read.');
    expect(screen.getByText('broken.epub: not a ZIP archive')).toBeInTheDocument();
  });

  it('shows the scan’s result as a toast, which stays closed', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    const { unmount } = await renderScanned(<LibraryScreen />, platform);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('1 book added.'));
    await userEvent.click(
      within(screen.getByRole('status')).getByRole('button', { name: 'Dismiss' }),
    );
    expect(screen.getByRole('status')).toBeEmptyDOMElement();

    // Back from a book: the result isn't shown again.
    unmount();
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('stays on the folder prompt when the picker is cancelled', async () => {
    const platform = await createFakePlatform(EMMA);
    platform.source.pickName = null;
    await renderWithProviders(<LibraryScreen />, platform);
    await userEvent.click(await screen.findByRole('button', { name: 'Choose folder' }));
    expect(screen.getByText('Choose your library folder')).toBeInTheDocument();
    expect(platform.source.reads).toEqual([]);
  });

  it('never scans on start, only on Rescan', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    await renderWithProviders(<LibraryScreen />, platform);
    expect(await screen.findByRole('button', { name: 'Scan for books' })).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 100));
    expect(platform.source.reads).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();

    platform.source.put('pride.epub', 'pride');
    platform.source.files.delete('emma.epub');
    await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));

    expect(await screen.findByRole('button', { name: /^Pride and Prejudice/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Emma/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 book added · 1 no longer in the folder.',
    );
  });

  it('says when a scan finds nothing new', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {});
    await renderScanned(<LibraryScreen />, platform);
    expect(await screen.findByText('No books found')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Library is up to date.'),
    );
  });

  it('asks for permission again, then scans on Rescan', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    platform.source.permission = 'prompt';
    await renderWithProviders(<LibraryScreen />, platform);

    const allow = await screen.findByRole('button', { name: 'Allow access to “Books”' });
    expect(screen.queryByRole('button', { name: 'Rescan' })).not.toBeInTheDocument();
    expect(platform.source.reads).toEqual([]);

    await userEvent.click(allow);
    await userEvent.click(await screen.findByRole('button', { name: 'Rescan' }));
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
  });

  it('deletes the extra copies a scan found, after asking', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'emma.epub': 'emma',
      'Copies/emma copy.epub': 'emma',
    });
    await renderScanned(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    expect(await screen.findByText('1 book added · 1 duplicate skipped.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Delete the copy from disk…' }));
    expect(screen.getByText(/This can’t be undone/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep them' }));
    expect(platform.source.deleted).toEqual([]);

    await userEvent.click(screen.getByRole('button', { name: 'Delete the copy from disk…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText('Deleted 1 copy.')).toBeInTheDocument();
    expect(platform.source.deleted).toHaveLength(1);
    // The book keeps its own file, and the library is unchanged.
    const [kept] = await platform.db.select<{ file_ref: string }>('SELECT file_ref FROM books');
    expect(platform.source.deleted[0]).not.toBe(kept!.file_ref);
    expect(platform.source.files.has(kept!.file_ref)).toBe(true);
    expect(screen.getByRole('button', { name: /^Emma/ })).toBeInTheDocument();
  });

  it('explains browsers that forget folders between visits', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    platform.source.permission = 'prompt';
    platform.source.remembersAccess = false;
    await renderWithProviders(<LibraryScreen />, platform);
    expect(await screen.findByRole('button', { name: 'Choose “Books” again' })).toBeInTheDocument();
    expect(screen.getByText(/can’t keep access to a folder between visits/)).toBeInTheDocument();
  });

  describe('toolbar', () => {
    const SHELF = {
      ...EMMA,
      dune: {
        title: 'Dune',
        authors: [{ name: 'Frank Herbert', sortName: null, role: 'aut' }],
        series: { name: 'Dune Chronicles', index: 1 },
      },
    };
    const shown = () =>
      screen.getAllByRole('article').map((a) => a.querySelector('.font-medium')!.textContent);

    async function shelf() {
      const platform = await createFakeLibraryPlatform(SHELF, {
        'a.epub': 'emma',
        'b.epub': 'pride',
        'c.epub': 'dune',
      });
      await renderScanned(<LibraryScreen />, platform);
      await screen.findByRole('button', { name: /^Dune/ });
      return platform;
    }

    it('searches as you type, and clears with Escape', async () => {
      await shelf();
      const search = screen.getByRole('searchbox', { name: 'Search library' });
      await userEvent.type(search, 'aust');
      await waitFor(() => expect(shown()).toEqual(['Emma']));
      expect(screen.getByTestId('book-count')).toHaveTextContent('1 book');
      await userEvent.type(search, '{Escape}');
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(screen.getByTestId('book-count')).toHaveTextContent('3 books');
    });

    it('offers to show everything when nothing matches', async () => {
      await shelf();
      await userEvent.type(screen.getByRole('searchbox'), 'zzz');
      await userEvent.click(await screen.findByRole('button', { name: 'Show all books' }));
      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(screen.getByRole('searchbox')).toHaveValue('');
    });

    it('sorts and filters, and remembers both', async () => {
      const platform = await shelf();
      expect(shown()).toEqual(['Dune', 'Pride and Prejudice', 'Emma']);
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'Title');
      await waitFor(() => expect(shown()).toEqual(['Dune', 'Emma', 'Pride and Prejudice']));

      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'Reading');
      expect(await screen.findByText('No matching books')).toBeInTheDocument();
      // The toolbar stays, so the filter can be changed back.
      expect(screen.getByRole('combobox', { name: 'Show' })).toHaveValue('reading');

      await waitFor(async () =>
        expect(await createLibrary(platform).getLibraryView()).toEqual({
          sort: 'title',
          status: 'reading',
          collection: null,
          layout: 'grid',
          format: null,
        }),
      );
    });

    it('switches between thumbnails and details, and remembers the choice', async () => {
      const platform = await shelf();
      const thumbnails = screen.getByRole('button', { name: 'Thumbnail view' });
      const details = screen.getByRole('button', { name: 'Details view' });
      expect(thumbnails).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('book-grid')).toBeInTheDocument();

      await userEvent.click(details);
      expect(details).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('book-list')).toBeInTheDocument();
      expect(screen.queryByTestId('book-grid')).not.toBeInTheDocument();
      // The same books, in the same order, with their details.
      expect(shown()).toEqual(['Dune', 'Pride and Prejudice', 'Emma']);
      const dune = screen.getAllByRole('article')[0]!;
      expect(dune).toHaveTextContent('Frank Herbert');
      expect(dune).toHaveTextContent('Series: Dune Chronicles #1');
      expect(dune).toHaveTextContent('Unread');
      expect(within(dune).getByRole('button', { name: 'Edit details' })).toBeInTheDocument();

      await waitFor(async () =>
        expect(await createLibrary(platform).getLibraryView()).toMatchObject({ layout: 'list' }),
      );
      await userEvent.click(thumbnails);
      expect(screen.getByTestId('book-grid')).toBeInTheDocument();
    });
  });

  describe('editing a book', () => {
    beforeEach(() => {
      // Vitest cannot make object URLs from jsdom Files; the preview only needs a URL.
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
      vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
    });
    afterEach(() => vi.restoreAllMocks());

    async function openEditor() {
      const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
      await renderScanned(<LibraryScreen />, platform);
      await screen.findByRole('button', { name: /^Emma/ });
      await userEvent.click(screen.getByRole('button', { name: 'Edit details' }));
      const dialog = await screen.findByRole('dialog', { name: 'Edit book details' });
      return { platform, dialog };
    }

    it('saves title, authors, series and tags, and the grid shows them', async () => {
      const { platform } = await openEditor();
      expect(screen.getByRole('button', { name: 'Edit details' })).toHaveAccessibleDescription(
        'Emma',
      );
      const title = screen.getByRole('textbox', { name: 'Title' });
      await userEvent.clear(title);
      await userEvent.type(title, 'Emma (Annotated)');
      await userEvent.click(screen.getByRole('button', { name: 'Add author' }));
      await userEvent.type(screen.getByRole('textbox', { name: 'Author 2' }), 'Fiona Stafford');
      await userEvent.type(screen.getByRole('textbox', { name: 'Series' }), 'Penguin Classics');
      await userEvent.type(screen.getByRole('spinbutton', { name: 'Number' }), '12');
      await userEvent.type(screen.getByRole('combobox', { name: 'Tags' }), 'Regency, Comedy');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(
        await screen.findByRole('button', { name: /^Emma \(Annotated\)/ }),
      ).toBeInTheDocument();
      expect(screen.getByText('Jane Austen, Fiona Stafford')).toBeInTheDocument();
      const [book] = await createLibrary(platform).listBooks();
      expect(await createLibrary(platform).getBookDetails(book!.id)).toMatchObject({
        series: { name: 'Penguin Classics', index: 12 },
        tags: ['Comedy', 'Regency'],
      });
    });

    it('removes an author and refuses to save without a title', async () => {
      await openEditor();
      // A lone author has no remove button: clearing the field removes them.
      expect(screen.queryByRole('button', { name: 'Remove author 1' })).not.toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Add author' }));
      await userEvent.type(screen.getByRole('textbox', { name: 'Author 2' }), 'Fiona Stafford');
      await userEvent.click(screen.getByRole('button', { name: 'Remove author 1' }));
      expect(screen.getByRole('textbox', { name: 'Author 1' })).toHaveValue('Fiona Stafford');
      expect(screen.queryByRole('textbox', { name: 'Author 2' })).not.toBeInTheDocument();

      await userEvent.clear(screen.getByRole('textbox', { name: 'Title' }));
      expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    });

    it('closes without saving on Cancel or Escape', async () => {
      const { platform } = await openEditor();
      await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' changed');
      await userEvent.keyboard('{Escape}');
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect((await createLibrary(platform).listBooks())[0]!.title).toBe('Emma');
    });

    it('replaces the cover with a chosen image', async () => {
      const { platform } = await openEditor();
      const file = new File([new Uint8Array([7, 7, 7])], 'cover.png', { type: 'image/png' });
      await userEvent.upload(screen.getByLabelText('Change cover…'), file);
      expect(screen.getByRole('img', { name: 'New cover' })).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      const [book] = await createLibrary(platform).listBooks();
      expect(platform.storage.files.get(book!.coverPath!)).toEqual(
        fakeThumbnail(new Uint8Array([7, 7, 7])),
      );
    });

    it('says why a cover could not be used, keeping the dialog open', async () => {
      await openEditor();
      const svg = new File(['<svg/>'], 'cover.webp', { type: 'image/webp' });
      await userEvent.upload(screen.getByLabelText('Change cover…'), svg);
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        'The details were saved, but not the cover: Yuga Reader can’t read that image.',
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });
  });

  describe('collections', () => {
    const SHELF = {
      ...EMMA,
      dune: { title: 'Dune', authors: [{ name: 'Frank Herbert', sortName: null, role: 'aut' }] },
    };
    const shown = () =>
      screen.getAllByRole('article').map((a) => a.querySelector('.line-clamp-2')!.textContent);

    async function shelf() {
      const platform = await createFakeLibraryPlatform(SHELF, {
        'a.epub': 'emma',
        'b.epub': 'pride',
        'c.epub': 'dune',
      });
      await renderScanned(<LibraryScreen />, platform);
      await screen.findByRole('button', { name: /^Dune/ });
      return platform;
    }

    async function create(name: string) {
      await userEvent.click(screen.getByRole('button', { name: 'New collection' }));
      await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), name);
    }

    it('makes a manual collection, adds a book to it from Edit, and shows only it', async () => {
      await shelf();
      await create('Favourites');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      // The new collection is shown at once, empty.
      expect(await screen.findByText('No books in “Favourites” yet')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Favourites' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );

      await userEvent.click(screen.getByRole('button', { name: 'All books' }));
      await screen.findByRole('button', { name: /^Dune/ });
      const dune = screen.getAllByRole('article').find((a) => a.textContent?.includes('Dune'))!;
      await userEvent.click(within(dune).getByRole('button', { name: 'Edit details' }));
      await userEvent.click(await screen.findByRole('checkbox', { name: 'Favourites' }));
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

      await userEvent.click(screen.getByRole('button', { name: 'Favourites' }));
      await waitFor(() => expect(shown()).toEqual(['Dune']));
    });

    it('makes a smart collection that fills itself from its rules', async () => {
      await shelf();
      await create('By Austen');
      await userEvent.click(screen.getByRole('radio', { name: /match rules/ }));
      await userEvent.selectOptions(
        screen.getByRole('combobox', { name: 'Rule 1' }),
        'Author contains',
      );
      await userEvent.type(screen.getByRole('textbox', { name: 'Rule 1 value' }), 'austen');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));

      await waitFor(() => expect(shown()).toEqual(['Emma']));
      expect(screen.getByRole('button', { name: /By Austen/, pressed: true })).toHaveAccessibleName(
        'By Austen (smart)',
      );
    });

    it('refuses a smart collection with an empty rule, and says why', async () => {
      await shelf();
      await create('Nothing');
      await userEvent.click(screen.getByRole('radio', { name: /match rules/ }));
      await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Rule 1' }), 'Tag is');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      expect(await screen.findByRole('alert')).toHaveTextContent('needs at least one rule');
    });

    it('opens the collections drawer, and closes it on a choice, Escape or a tap beside it', async () => {
      await shelf();
      await create('Favourites');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      expect(await screen.findByTestId('collection-heading')).toHaveTextContent('Favourites');

      const toggle = screen.getByRole('button', { name: 'Collections' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await userEvent.click(toggle);
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      // Focus goes to the collection shown.
      expect(screen.getByRole('button', { name: 'Favourites' })).toHaveFocus();
      await userEvent.click(screen.getByRole('button', { name: 'All books' }));
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await waitFor(() =>
        expect(screen.getByTestId('collection-heading')).toHaveTextContent('All books'),
      );

      await userEvent.click(toggle);
      await userEvent.keyboard('{Escape}');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');

      await userEvent.click(toggle);
      await userEvent.click(screen.getByTestId('drawer-backdrop'));
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('navigation', { name: 'Collections' })).toBeInTheDocument();
    });

    it('keeps focus in the open drawer, and gives it back to its button on closing', async () => {
      await shelf();
      await create('Favourites');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      const toggle = await screen.findByRole('button', { name: 'Collections' });
      await userEvent.click(toggle);
      const nav = screen.getByRole('navigation', { name: 'Collections' });
      const items = within(nav).getAllByRole('button');
      expect(items.at(-1)).toHaveAccessibleName('New collection');

      // Tab from the last goes round to the first, and back.
      items.at(-1)!.focus();
      await userEvent.tab();
      expect(items[0]).toHaveFocus();
      await userEvent.tab({ shift: true });
      expect(items.at(-1)).toHaveFocus();

      await userEvent.keyboard('{Escape}');
      expect(toggle).toHaveFocus();
    });

    it('closes only the drawer on Escape while selecting books', async () => {
      await shelf();
      await userEvent.click(screen.getByRole('button', { name: 'Select' }));
      expect(screen.getByRole('region', { name: 'Selected books' })).toBeInTheDocument();
      const toggle = screen.getByRole('button', { name: 'Collections' });
      await userEvent.click(toggle);
      await userEvent.keyboard('{Escape}');
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.getByRole('region', { name: 'Selected books' })).toBeInTheDocument();

      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('region', { name: 'Selected books' })).toBeNull();
    });

    it('renames and deletes a collection, going back to all books', async () => {
      const platform = await shelf();
      const library = createLibrary(platform);
      await create('Shelf');
      await userEvent.click(screen.getByRole('button', { name: 'Create' }));
      await userEvent.click(await screen.findByRole('button', { name: 'Edit “Shelf”' }));
      const name = screen.getByRole('textbox', { name: 'Name' });
      await userEvent.clear(name);
      await userEvent.type(name, 'Top shelf');
      await userEvent.click(screen.getByRole('button', { name: 'Save' }));
      expect(await screen.findByRole('button', { name: 'Top shelf' })).toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Edit “Top shelf”' }));
      await userEvent.click(screen.getByRole('button', { name: 'Delete…' }));
      expect(screen.getByText(/Its books stay in your library/)).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'Delete collection' }));

      await waitFor(() => expect(shown()).toHaveLength(3));
      expect(screen.queryByRole('button', { name: 'Top shelf' })).not.toBeInTheDocument();
      expect(await library.collections.list()).toEqual([]);
    });
  });
});

describe('coming back to the library', () => {
  it('finds the search and the place it was left at', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'emma.epub': 'emma',
      'pride.epub': 'pride',
    });
    const onOpenBook = vi.fn();
    await renderScanned(<LibraryScreen onOpenBook={onOpenBook} />, platform);
    await screen.findByRole('button', { name: /^Pride/ });
    await userEvent.type(screen.getByRole('searchbox'), 'aust');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    Object.defineProperty(window, 'scrollY', { value: 640, configurable: true });
    const scrollTo = vi.spyOn(window, 'scrollTo');
    try {
      await userEvent.click(screen.getByRole('button', { name: /^Emma/ }));
      expect(onOpenBook).toHaveBeenCalled();
      cleanup();
      // The book's page was at the top.
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });

      await renderWithProviders(<LibraryScreen onOpenBook={onOpenBook} />, platform);
      expect(await screen.findByRole('searchbox')).toHaveValue('aust');
      await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
      expect(scrollTo).toHaveBeenCalledWith(0, 640);
    } finally {
      scrollTo.mockRestore();
      Object.defineProperty(window, 'scrollY', { value: 0, configurable: true });
    }
  });
});

describe('selecting books', () => {
  const SHELF = {
    ...EMMA,
    dune: { title: 'Dune', authors: [{ name: 'Frank Herbert', sortName: null, role: 'aut' }] },
  };
  const card = (title: RegExp) => screen.getByRole('button', { name: title });

  async function shelf() {
    const platform = await createFakeLibraryPlatform(SHELF, {
      'a.epub': 'emma',
      'b.epub': 'pride',
      'c.epub': 'dune',
    });
    const onOpenBook = vi.fn();
    await renderScanned(<LibraryScreen onOpenBook={onOpenBook} />, platform);
    await screen.findByRole('button', { name: /^Dune/ });
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    const bar = screen.getByRole('region', { name: 'Selected books' });
    return { platform, onOpenBook, bar, library: createLibrary(platform) };
  }

  it('selects books with clicks and Shift-click instead of opening them', async () => {
    const { onOpenBook, bar } = await shelf();
    expect(screen.queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument();
    expect(within(bar).getByRole('button', { name: 'Mark finished' })).toBeDisabled();

    // Newest first: Dune, Pride and Prejudice, Emma.
    await userEvent.click(card(/^Dune/));
    expect(card(/^Dune/)).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('selected-count')).toHaveTextContent('1 book selected');
    const user = userEvent.setup();
    await user.keyboard('{Shift>}');
    await user.click(card(/^Emma/));
    await user.keyboard('{/Shift}');
    expect(screen.getByTestId('selected-count')).toHaveTextContent('3 books selected');
    await userEvent.click(card(/^Pride/));
    expect(card(/^Pride/)).toHaveAttribute('aria-pressed', 'false');
    expect(onOpenBook).not.toHaveBeenCalled();

    await userEvent.click(within(bar).getByRole('button', { name: 'Select all 3' }));
    expect(screen.getByTestId('selected-count')).toHaveTextContent('3 books selected');
    await userEvent.click(within(bar).getByRole('button', { name: 'Select none' }));
    expect(screen.getByTestId('selected-count')).toHaveTextContent('Select books');

    await userEvent.keyboard('{Control>}a{/Control}');
    expect(screen.getByTestId('selected-count')).toHaveTextContent('3 books selected');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('region', { name: 'Selected books' })).not.toBeInTheDocument();
    await userEvent.click(card(/^Dune/));
    expect(onOpenBook).toHaveBeenCalled();
  });

  it('marks the selected books finished and unread', async () => {
    const { bar } = await shelf();
    await userEvent.click(card(/^Dune/));
    await userEvent.click(card(/^Emma/));
    await userEvent.click(within(bar).getByRole('button', { name: 'Mark finished' }));
    expect(await within(bar).findByText('Marked 2 books finished.')).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Show' }), 'Finished');
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('2 books'));

    await userEvent.click(within(bar).getByRole('button', { name: 'Mark unread' }));
    expect(await screen.findByText('No matching books')).toBeInTheDocument();
  });

  it('tags the selected books and takes the tag off again', async () => {
    const { bar, library } = await shelf();
    await userEvent.click(card(/^Dune/));
    await userEvent.click(card(/^Pride/));
    await userEvent.click(within(bar).getByRole('button', { name: 'Tags…' }));
    const dialog = screen.getByRole('dialog', { name: 'Tags for 2 books' });
    await userEvent.type(within(dialog).getByRole('combobox', { name: 'Tag' }), 'Keep');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add tag' }));
    expect(await within(bar).findByText('Tagged 2 books “Keep”.')).toBeInTheDocument();
    expect(await library.listTags()).toEqual(['Keep']);

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search library' }), 'keep');
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('2 books'));

    await userEvent.click(within(bar).getByRole('button', { name: 'Tags…' }));
    const again = screen.getByRole('dialog', { name: 'Tags for 2 books' });
    await userEvent.type(within(again).getByRole('combobox', { name: 'Tag' }), 'keep');
    await userEvent.click(within(again).getByRole('button', { name: 'Remove tag' }));
    expect(await within(bar).findByText('Took the tag “keep” off 2 books.')).toBeInTheDocument();
    expect(await library.listTags()).toEqual([]);
  });

  it('adds the selected books to a new collection, and takes them out again', async () => {
    const { bar } = await shelf();
    await userEvent.click(card(/^Dune/));
    await userEvent.click(card(/^Emma/));
    await userEvent.click(within(bar).getByRole('button', { name: 'Add to collection…' }));
    const dialog = screen.getByRole('dialog', { name: 'Add 2 books to a collection' });
    // No manual collection yet: the only choice is a new one.
    expect(within(dialog).getByRole('combobox', { name: 'Collection' })).toHaveValue('');
    await userEvent.type(
      within(dialog).getByRole('textbox', { name: 'Name of the new collection' }),
      'Weekend',
    );
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(await within(bar).findByText('Added 2 books to “Weekend”.')).toBeInTheDocument();

    await userEvent.click(await screen.findByRole('button', { name: 'Weekend' }));
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('2 books'));
    // Still selecting, and the selection carries over to what is shown.
    expect(screen.getByTestId('selected-count')).toHaveTextContent('2 books selected');
    await userEvent.click(card(/^Emma/));
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from “Weekend”' }));
    expect(await within(bar).findByText('Took 1 book out of “Weekend”.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('1 book'));
  });
});

describe('changes to the folder', () => {
  it('wait for Rescan, where the folder is watched or not', async () => {
    for (const watchable of [true, false]) {
      const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
      platform.source.watchable = watchable;
      const { unmount } = await renderScanned(<LibraryScreen />, platform);
      await screen.findByRole('button', { name: /^Emma/ });
      const reads = platform.source.reads.length;

      platform.source.put('pride.epub', 'pride');
      platform.source.change();
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
      await new Promise((r) => setTimeout(r, 1600));
      expect(platform.source.reads.length).toBe(reads);
      expect(screen.queryByRole('button', { name: /^Pride/ })).not.toBeInTheDocument();

      await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));
      expect(
        await screen.findByRole('button', { name: /^Pride and Prejudice/ }),
      ).toBeInTheDocument();
      unmount();
    }
  });
});

describe('archive, remove and duplicates', () => {
  const SHELF = {
    ...EMMA,
    copy: { title: 'emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
  };

  async function shelf() {
    const platform = await createFakeLibraryPlatform(SHELF, {
      'a.epub': 'emma',
      'b.epub': 'pride',
      'c.epub': 'copy',
    });
    const onOpenBook = vi.fn();
    await renderScanned(<LibraryScreen onOpenBook={onOpenBook} />, platform);
    await screen.findByRole('button', { name: /^Pride/ });
    return { platform, onOpenBook };
  }
  const show = (label: string) =>
    userEvent.selectOptions(screen.getByRole('combobox', { name: 'Show' }), label);
  const selectThe = async (title: RegExp) => {
    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    await userEvent.click(screen.getByRole('button', { name: title }));
    return screen.getByRole('region', { name: 'Selected books' });
  };

  it('archives a book and puts it back', async () => {
    await shelf();
    const bar = await selectThe(/^Pride/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Archive' }));
    expect(
      await within(bar).findByText('Archived 1 book. Find them under Show: Archived.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('2 books'));

    await show('Archived');
    expect(await screen.findByText(/Archived books are kept out/)).toBeInTheDocument();
    // Still selected, now that it is shown again.
    await waitFor(() =>
      expect(screen.getByTestId('selected-count')).toHaveTextContent('1 book selected'),
    );
    await userEvent.click(within(bar).getByRole('button', { name: 'Unarchive' }));
    expect(await screen.findByText('No archived books')).toBeInTheDocument();
  });

  it('removes a book, keeps it out of the library, and restores it', async () => {
    const { platform, onOpenBook } = await shelf();
    const bar = await selectThe(/^Pride/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from library' }));
    expect(await within(bar).findByText(/the files stay in the folder/)).toBeInTheDocument();
    await userEvent.click(within(bar).getByRole('button', { name: 'Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('up to date'));
    expect(screen.queryByRole('button', { name: /^Pride/ })).not.toBeInTheDocument();
    expect(platform.source.files.has('b.epub')).toBe(true);

    await show('Removed');
    // Not opened or edited while removed.
    await userEvent.click(await screen.findByRole('button', { name: /^Pride/ }));
    expect(onOpenBook).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Edit details' })).not.toBeInTheDocument();

    const again = await selectThe(/^Pride/);
    expect(within(again).queryByRole('button', { name: 'Tags…' })).not.toBeInTheDocument();
    await userEvent.click(within(again).getByRole('button', { name: 'Restore' }));
    expect(await screen.findByText('No removed books')).toBeInTheDocument();
    await show('All books');
    expect(await screen.findByRole('button', { name: /^Pride/ })).toBeInTheDocument();
  });

  it('deletes a removed book from the disk after asking', async () => {
    const { platform } = await shelf();
    const bar = await selectThe(/^Pride/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from library' }));
    await within(bar).findByText(/the files stay in the folder/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Done' }));
    await show('Removed');

    const again = await selectThe(/^Pride/);
    await userEvent.click(within(again).getByRole('button', { name: 'Delete from disk…' }));
    let dialog = await screen.findByRole('dialog', { name: 'Delete 1 book from the disk?' });
    expect(dialog).toHaveTextContent('can’t be undone');
    // Cancelling deletes nothing.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(platform.source.files.has('b.epub')).toBe(true);

    await userEvent.click(within(again).getByRole('button', { name: 'Delete from disk…' }));
    dialog = await screen.findByRole('dialog', { name: 'Delete 1 book from the disk?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(await within(again).findByText('Deleted 1 book from the disk.')).toBeInTheDocument();
    expect(platform.source.deleted).toEqual(['b.epub']);
    expect(await screen.findByText('No removed books')).toBeInTheDocument();
  });

  it('says which removed books could not be deleted', async () => {
    const { platform } = await shelf();
    const bar = await selectThe(/^Pride/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from library' }));
    await within(bar).findByText(/the files stay in the folder/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Done' }));
    await show('Removed');
    platform.source.deleteError = 'The folder is read-only';
    const again = await selectThe(/^Pride/);
    await userEvent.click(within(again).getByRole('button', { name: 'Delete from disk…' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(
      await within(again).findByText(
        'Couldn’t delete “Pride and Prejudice”: The folder is read-only',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Pride/ })).toBeInTheDocument();
  });

  it('counts possible duplicates in the Show menu and shows them together', async () => {
    await shelf();
    const option = await screen.findByRole('option', { name: 'Possible duplicates (2)' });
    expect(option).toBeInTheDocument();
    await show('Possible duplicates (2)');
    await waitFor(() => expect(screen.getByTestId('book-count')).toHaveTextContent('2 books'));
    expect(screen.getByText(/Books with the same title and authors/)).toBeInTheDocument();

    const bar = await selectThe(/^emma/);
    await userEvent.click(within(bar).getByRole('button', { name: 'Remove from library' }));
    expect(await screen.findByText('No possible duplicates')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Possible duplicates' })).toBeInTheDocument();
  });
});

describe('importing from Calibre', () => {
  const calibreEmma = calibreBook('Jane Austen/Emma (1)/Emma - Jane Austen.epub', {
    title: 'Emma: A Novel',
    authors: ['Jane Austen'],
    tags: ['Classic'],
  });

  async function calibreShelf(books = [calibreEmma]) {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'Jane Austen/Emma (1)/Emma - Jane Austen.epub': 'emma',
      'pride.epub': 'pride',
    });
    // Scanned before Calibre's library is there: the import has something to change.
    await createLibrary(platform).scan();
    platform.source.calibreLibrary = { libraries: [''], books };
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    return platform;
  }

  it('offers no import where the folder has no Calibre library', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    await renderScanned(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    expect(screen.queryByRole('button', { name: 'Import from Calibre' })).not.toBeInTheDocument();
  });

  it('asks first, then takes Calibre’s details and says what it did', async () => {
    await calibreShelf();
    await userEvent.click(await screen.findByRole('button', { name: 'Import from Calibre' }));
    const dialog = screen.getByRole('dialog', { name: 'Import from Calibre' });
    expect(dialog).toHaveTextContent('The books of the Calibre library in “Books”');

    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByRole('button', { name: /^Emma: A Novel/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Imported Calibre’s details for 1 book.');
  });

  it('changes nothing when cancelled', async () => {
    await calibreShelf();
    await userEvent.click(await screen.findByRole('button', { name: 'Import from Calibre' }));
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Emma/ })).toHaveAccessibleName(/^Emma(?!:)/);
  });

  it('says why it couldn’t import', async () => {
    await calibreShelf([]);
    await userEvent.click(await screen.findByRole('button', { name: 'Import from Calibre' }));
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'There are no Calibre books in your library folder.',
    );
  });

  it('points out Calibre books not in the library yet', async () => {
    await calibreShelf([calibreEmma, calibreBook('Elsewhere/Other.epub', { title: 'Other' })]);
    await userEvent.click(await screen.findByRole('button', { name: 'Import from Calibre' }));
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(
      await screen.findByText(
        /1 Calibre book isn’t in the library yet: rescan, then import again\./,
      ),
    ).toBeInTheDocument();
  });
});

describe('stopping', () => {
  beforeEach(() => {
    // Vitest cannot make object URLs from jsdom Blobs; imported covers only need a URL.
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:cover');
    vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined);
  });
  afterEach(() => vi.restoreAllMocks());

  /** Makes reading `path` wait until the returned function is called. */
  function holdRead(platform: Awaited<ReturnType<typeof createFakeLibraryPlatform>>, path: string) {
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const read = platform.source.read.bind(platform.source);
    platform.source.read = (async (ref: string) => {
      if (ref === path) await held;
      return read(ref);
    }) as typeof platform.source.read;
    return release;
  }

  it('stops a scan, keeping the books it found', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'a-emma.epub': 'emma',
      'b-pride.epub': 'pride',
    });
    const release = holdRead(platform, 'b-pride.epub');
    await renderScanned(<LibraryScreen />, platform);
    expect(await screen.findByText('Scanning… reading 1 of 2')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Stop scan' }));
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(
      await screen.findByText('Scan stopped: 1 book added. Click Rescan to finish.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Pride/ })).not.toBeInTheDocument();
    release();
    platform.source.put('c.epub', 'emma-copy');

    await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));
    expect(await screen.findByRole('button', { name: /^Pride/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('1 book added · 1 couldn’t be read.');
  });

  it('stops an import from Calibre, keeping what it did', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'Austen/Emma/emma.epub': 'emma',
      'Austen/Pride/pride.epub': 'pride',
    });
    const book = (file: string, title: string, cover: string) =>
      calibreBook(file, { title, cover });
    await createLibrary(platform).scan();
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [
        book('Austen/Emma/emma.epub', 'Emma (Calibre)', 'Austen/Emma/cover.jpg'),
        book('Austen/Pride/pride.epub', 'Pride (Calibre)', 'Austen/Pride/cover.jpg'),
      ],
    };
    platform.source.others.set('Austen/Emma/cover.jpg', new Uint8Array([0xff, 0xd8, 1]));
    platform.source.others.set('Austen/Pride/cover.jpg', new Uint8Array([0xff, 0xd8, 2]));
    holdRead(platform, 'Austen/Pride/cover.jpg');
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });

    await userEvent.click(await screen.findByRole('button', { name: 'Import from Calibre' }));
    const dialog = screen.getByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Import' }));
    expect(await within(dialog).findByText('Importing covers… 1 of 2')).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('status')).toHaveTextContent(
      'Calibre import stopped. Imported Calibre’s details for 2 books, with 1 cover. Import again to finish.',
    );
    expect(await screen.findByRole('button', { name: /^Pride \(Calibre\)/ })).toBeInTheDocument();
  });
});

describe('exporting every book’s annotations', () => {
  const setup = async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {
      'emma.epub': 'emma',
      'pride.epub': 'pride',
    });
    const library = createLibrary(platform);
    await library.scan();
    const books = await library.listBooks();
    const emma = books.find((b) => b.title === 'Emma')!;
    await library.annotations.addHighlight(emma.id, {
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:4)',
      text: 'Emma Woodhouse',
      style: 'green',
      note: 'The heroine.',
    });
    await library.annotations.addBookmark(emma.id, { cfi: 'epubcfi(/6/6!/4/2/1:0)', text: 'Two' });
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    return platform;
  };

  it('exports them as a zip of Markdown files', async () => {
    const user = userEvent.setup();
    const platform = await setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Export all annotations as Markdown…' }));
    await waitFor(() => expect(platform.exported).toHaveLength(1));
    const [file] = platform.exported;
    expect(file!.name).toMatch(/^Yuga Reader annotations \d{4}-\d\d-\d\d\.zip$/);
    expect(file!.mime).toBe('application/zip');
    expect(file!.text).toContain('Emma - Jane Austen.md');
    expect(file!.text).toContain('> Emma Woodhouse');
    expect(screen.getByRole('status')).toHaveTextContent('Exported 2 annotations from 1 book.');
  });

  it('exports them as one JSON file, from the keyboard', async () => {
    const user = userEvent.setup();
    const platform = await setup();
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menuitem', { name: /as Markdown/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(platform.exported).toHaveLength(1));
    const json = JSON.parse(platform.exported[0]!.text);
    expect(json.books.map((b: { title: string }) => b.title)).toEqual(['Emma']);
    expect(json.books[0].annotations[0]).toMatchObject({
      kind: 'highlight',
      styles: ['green'],
      note: 'The heroine.',
    });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(screen.getByRole('button', { name: 'More' })).toHaveFocus();
  });

  it('says when there is nothing to export', async () => {
    const user = userEvent.setup();
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    await renderScanned(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: /as JSON/ }));
    expect(await screen.findByText(/No highlights, notes or bookmarks/)).toBeInTheDocument();
    expect(platform.exported).toEqual([]);
  });
});

describe('sync', () => {
  it('brings in another device’s changes on its own, and syncs on request', async () => {
    const cloud = memoryCloudFolder();
    // Another device, with the same book, renames it and syncs.
    const other = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    const otherFiles = cloud.device();
    const otherLibrary = createLibrary(other);
    await otherLibrary.scan();
    const [book] = await otherLibrary.listBooks();
    await otherLibrary.updateBook(book!.id, {
      ...(await otherLibrary.getBookDetails(book!.id))!,
      title: 'Emma (annotated)',
    });
    await syncOnce(otherLibrary.sync, folderTransport(otherFiles, await otherLibrary.sync.node()));

    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    Object.assign(platform.source, { syncFiles: cloud.device() });
    cloud.deliver();
    const user = userEvent.setup();
    await renderScanned(<LibraryScreen />, platform);
    expect(
      await screen.findByRole('button', { name: /^Emma \(annotated\)/ }, { timeout: 5000 }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Sync now' }));
    expect(await screen.findByText('Synced: everything was up to date.')).toBeInTheDocument();
  });

  it('offers no sync where the platform can’t write the folder', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    const user = userEvent.setup();
    await renderScanned(<LibraryScreen />, platform);
    await screen.findByRole('button', { name: /^Emma/ });
    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: 'Sync now' })).not.toBeInTheDocument();
  });
});
