import { describe, expect, it } from 'vitest';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { CollectionError, normalizeRule, ruleSql } from './collections.ts';
import { createLibrary, type Library } from './library.ts';

const BOOKS = {
  dune: {
    title: 'Dune',
    authors: [{ name: 'Frank Herbert', sortName: null, role: 'aut' }],
    series: { name: 'Dune Chronicles', index: 1 },
  },
  foundation: {
    title: 'Foundation',
    authors: [{ name: 'Isaac Asimov', sortName: null, role: 'aut' }],
  },
  emma: { title: 'Emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
  percent: { title: '100% Pure' },
};

async function shelf() {
  const platform = await createFakeLibraryPlatform(BOOKS, {
    'a.epub': 'dune',
    'b.epub': 'foundation',
    'c.epub': 'emma',
    'd.epub': 'percent',
  });
  const library = createLibrary(platform);
  await library.scan();
  const books = await library.listBooks();
  const id = (title: string) => books.find((b) => b.title === title)!.id;
  return { platform, library, id };
}

const titles = async (library: Library, collection: string, more = {}) =>
  (await library.listBooks({ collection, sort: 'title', ...more })).map((b) => b.title);

async function tag(library: Library, bookId: string, tags: string[]) {
  const d = (await library.getBookDetails(bookId))!;
  await library.updateBook(bookId, { ...d, tags });
}

describe('manual collections', () => {
  it('holds the books put in it, and lets them out again', async () => {
    const { library, id } = await shelf();
    const favourites = await library.collections.create('  Favourites ', null);
    expect(favourites).toEqual({ id: favourites.id, name: 'Favourites', rule: null });

    await library.collections.setMembership(favourites.id, [id('Emma'), id('Dune')], true);
    // Adding a book twice changes nothing.
    await library.collections.setMembership(favourites.id, [id('Emma')], true);
    expect(await titles(library, favourites.id)).toEqual(['Dune', 'Emma']);
    expect(await library.collections.ofBook(id('Emma'))).toEqual([favourites.id]);

    await library.collections.setMembership(favourites.id, [id('Emma')], false);
    expect(await titles(library, favourites.id)).toEqual(['Dune']);
    expect(await library.collections.ofBook(id('Emma'))).toEqual([]);
  });

  it('combines with search, status and sort', async () => {
    const { library, id } = await shelf();
    const c = await library.collections.create('Mixed', null);
    await library.collections.setMembership(c.id, [id('Emma'), id('Dune'), id('Foundation')], true);
    await library.saveReadingPosition(id('Dune'), { cfi: 'epubcfi(/6/2!)', fraction: 0.4 });
    expect(await titles(library, c.id, { status: 'unread' })).toEqual(['Emma', 'Foundation']);
    expect(await titles(library, c.id, { search: 'asimov' })).toEqual(['Foundation']);
  });

  it('hides books that leave the folder, and shows them again when they return', async () => {
    const { platform, library, id } = await shelf();
    const c = await library.collections.create('Kept', null);
    await library.collections.setMembership(c.id, [id('Emma')], true);
    platform.source.move('c.epub', 'elsewhere/c.epub');
    platform.source.files.delete('elsewhere/c.epub');
    await library.scan();
    expect(await titles(library, c.id)).toEqual([]);
    platform.source.put('back.epub', 'emma');
    await library.scan();
    expect(await titles(library, c.id)).toEqual(['Emma']);
  });
});

describe('smart collections', () => {
  it('follows its rule as books are tagged and read (the plan’s journey)', async () => {
    const { library, id } = await shelf();
    const c = await library.collections.create('Unread sci-fi', {
      match: 'all',
      conditions: [
        { field: 'status', is: 'unread' },
        { field: 'tag', is: 'sci-fi' },
      ],
    });
    expect(await titles(library, c.id)).toEqual([]);

    await tag(library, id('Dune'), ['Sci-Fi']);
    await tag(library, id('Foundation'), ['sci-fi', 'Classics']);
    expect(await titles(library, c.id)).toEqual(['Dune', 'Foundation']);

    await library.saveReadingPosition(id('Dune'), { cfi: 'epubcfi(/6/2!)', fraction: 0.2 });
    expect(await titles(library, c.id)).toEqual(['Foundation']);
  });

  it('matches any condition when asked to', async () => {
    const { library } = await shelf();
    const c = await library.collections.create('Either', {
      match: 'any',
      conditions: [
        { field: 'author', contains: 'austen' },
        { field: 'series', contains: 'CHRONICLES' },
      ],
    });
    expect(await titles(library, c.id)).toEqual(['Dune', 'Emma']);
  });

  it('matches title text literally, wildcards included', async () => {
    const { library } = await shelf();
    const percent = await library.collections.create('Percent', {
      match: 'all',
      conditions: [{ field: 'title', contains: '100%' }],
    });
    const underscore = await library.collections.create('Underscore', {
      match: 'all',
      conditions: [{ field: 'title', contains: '_' }],
    });
    expect(await titles(library, percent.id)).toEqual(['100% Pure']);
    expect(await titles(library, underscore.id)).toEqual([]);
  });

  it('refuses to take books by hand', async () => {
    const { library, id } = await shelf();
    const c = await library.collections.create('Smart', {
      match: 'all',
      conditions: [{ field: 'status', is: 'finished' }],
    });
    await expect(library.collections.setMembership(c.id, [id('Emma')], true)).rejects.toThrow(
      'matching its rule',
    );
  });
});

describe('managing collections', () => {
  it('lists collections by name, renames them and replaces rules', async () => {
    const { library } = await shelf();
    const b = await library.collections.create('b shelf', null);
    const a = await library.collections.create('A shelf', {
      match: 'all',
      conditions: [{ field: 'status', is: 'reading' }],
    });
    expect((await library.collections.list()).map((c) => c.name)).toEqual(['A shelf', 'b shelf']);

    const renamed = await library.collections.update(a.id, 'Reading now', {
      match: 'any',
      conditions: [{ field: 'tag', is: 'Next' }],
    });
    expect(renamed).toEqual({
      id: a.id,
      name: 'Reading now',
      rule: { match: 'any', conditions: [{ field: 'tag', is: 'Next' }] },
    });
    // A manual collection stays manual, whatever is passed.
    const still = await library.collections.update(b.id, 'B shelf', {
      match: 'all',
      conditions: [{ field: 'status', is: 'reading' }],
    });
    expect(still.rule).toBeNull();
  });

  it('refuses blank names and rules with nothing to match', async () => {
    const { library } = await shelf();
    await expect(library.collections.create('  ', null)).rejects.toThrow(CollectionError);
    await expect(
      library.collections.create('Empty', {
        match: 'all',
        conditions: [{ field: 'tag', is: '  ' }],
      }),
    ).rejects.toThrow('at least one rule');
    expect(await library.collections.list()).toEqual([]);
  });

  it('deletes a collection but not its books, and forgets it was being shown', async () => {
    const { platform, library, id } = await shelf();
    const c = await library.collections.create('Gone', null);
    await library.collections.setMembership(c.id, [id('Emma')], true);
    await library.saveLibraryView({
      sort: 'title',
      status: 'all',
      collection: c.id,
      layout: 'grid',
      format: null,
    });
    expect((await library.getLibraryView()).collection).toBe(c.id);

    await library.collections.remove(c.id);
    expect(await library.collections.list()).toEqual([]);
    expect(await library.listBooks({ collection: c.id })).toEqual([]);
    expect(await library.listBooks()).toHaveLength(4);
    expect((await library.getLibraryView()).collection).toBeNull();
    // Kept as a soft delete for sync, without its members.
    expect(
      await platform.db.select('SELECT deleted_at IS NOT NULL AS deleted FROM collections'),
    ).toEqual([{ deleted: 1 }]);
    expect(await platform.db.select('SELECT * FROM collection_books')).toEqual([]);
  });

  it('shows nothing for a smart collection whose stored rule is broken', async () => {
    const { platform, library } = await shelf();
    const c = await library.collections.create('Broken', {
      match: 'all',
      conditions: [{ field: 'status', is: 'unread' }],
    });
    await platform.db.execute("UPDATE collections SET rule_json = '{nope' WHERE id = ?", [c.id]);
    expect(await library.listBooks({ collection: c.id })).toEqual([]);
    expect((await library.collections.get(c.id))!.rule).toEqual({ match: 'all', conditions: [] });
  });
});

describe('normalizeRule and ruleSql', () => {
  it('drops blank and unknown conditions and trims text', () => {
    expect(
      normalizeRule({
        match: 'bogus' as 'all',
        conditions: [
          { field: 'tag', is: '  Sci   Fi ' },
          { field: 'author', contains: ' ' },
          { field: 'status', is: 'abandoned' as 'unread' },
          { field: 'title', contains: 'war' },
        ],
      }),
    ).toEqual({
      match: 'all',
      conditions: [
        { field: 'tag', is: 'Sci Fi' },
        { field: 'title', contains: 'war' },
      ],
    });
  });

  it('joins conditions with AND or OR, with every value a parameter', () => {
    const { sql, params } = ruleSql({
      match: 'any',
      conditions: [
        { field: 'status', is: 'unread' },
        { field: 'title', contains: "it's 50%" },
      ],
    });
    expect(sql).toMatch(/ OR /);
    expect(sql).not.toContain("it's");
    expect(params).toEqual(['unread', "%it's 50\\%%"]);
  });
});
