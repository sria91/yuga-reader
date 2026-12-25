import type { Cfi } from '@yuga/reader';
import { describe, expect, it } from 'vitest';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { AnnotationError } from './annotations.ts';
import { createLibrary } from './library.ts';

const BOOKS = { emma: { title: 'Emma' }, pride: { title: 'Pride and Prejudice' } };

async function setup() {
  const platform = await createFakeLibraryPlatform(BOOKS, { 'Austen/emma.epub': 'emma' });
  const library = createLibrary(platform);
  await library.scan();
  const [book] = await library.listBooks();
  return { platform, library, bookId: book!.id, annotations: library.annotations };
}

const at = (path: string) => `epubcfi(/6/4!/4/${path})` as Cfi;

describe('annotations', () => {
  it('keeps highlights and bookmarks in book order, whenever they were made', async () => {
    const { annotations, bookId } = await setup();
    await annotations.addHighlight(bookId, {
      cfi: at('10,/1:0,/1:5'),
      text: 'Later',
      style: 'blue',
    });
    await annotations.addBookmark(bookId, { cfi: at('2/1:0'), text: '  Chapter   One ' });
    await annotations.addHighlight(bookId, {
      cfi: at('4,/1:2,/1:9'),
      text: 'handsome,\n clever',
      style: 'yellow',
      note: '  Emma, at once.\n\n ',
    });

    const list = await annotations.list(bookId);
    expect(list.map((a) => [a.kind, a.text, a.style, a.note])).toEqual([
      ['bookmark', 'Chapter One', null, null],
      ['highlight', 'handsome, clever', 'yellow', 'Emma, at once.'],
      ['highlight', 'Later', 'blue', null],
    ]);
  });

  it('changes a highlight’s style and note, and moves it', async () => {
    const { annotations, bookId } = await setup();
    const h = await annotations.addHighlight(bookId, {
      cfi: at('4,/1:2,/1:9'),
      text: 'clever',
      style: 'yellow',
      note: 'first',
    });
    const styled = await annotations.update(h.id, { style: 'underline' });
    expect([styled.style, styled.note]).toEqual(['underline', 'first']);
    const cleared = await annotations.update(h.id, { note: '   ' });
    expect(cleared.note).toBeNull();
    const moved = await annotations.update(h.id, { cfi: at('6,/1:0,/1:6') });
    expect([moved.cfi, moved.style]).toEqual([at('6,/1:0,/1:6'), 'underline']);
  });

  it('removes an annotation from the book, keeping it marked for sync', async () => {
    const { platform, annotations, bookId } = await setup();
    const b = await annotations.addBookmark(bookId, { cfi: at('2/1:0'), text: 'Page' });
    await annotations.remove(b.id);
    expect(await annotations.list(bookId)).toEqual([]);
    expect(await annotations.get(b.id)).toBeNull();
    const [row] = await platform.db.select<{ deleted_at: string | null }>(
      'SELECT deleted_at FROM annotations WHERE id = ?',
      [b.id],
    );
    expect(row!.deleted_at).not.toBeNull();
  });

  it('refuses what it cannot save', async () => {
    const { annotations, bookId } = await setup();
    const highlight = { cfi: at('4,/1:0,/1:5'), text: 'Emma', style: 'yellow' as const };
    await expect(annotations.addHighlight(bookId, { ...highlight, text: '  ' })).rejects.toThrow(
      AnnotationError,
    );
    await expect(annotations.addHighlight(bookId, { ...highlight, cfi: '/6/4' })).rejects.toThrow(
      'Not a position in the book.',
    );
    await expect(
      annotations.addHighlight(bookId, { ...highlight, style: 'orange' as never }),
    ).rejects.toThrow('Not a highlight style: orange.');
    await expect(annotations.addHighlight('no-such-book', highlight)).rejects.toThrow(
      'This book is no longer in your library.',
    );
    const b = await annotations.addBookmark(bookId, { cfi: at('2/1:0'), text: '' });
    await expect(annotations.update(b.id, { note: 'x' })).rejects.toThrow(
      'A bookmark has no style or note.',
    );
    await expect(annotations.update('gone', { note: 'x' })).rejects.toThrow(AnnotationError);
  });

  it('survive the book being moved, renamed, removed and restored', async () => {
    const { platform, library, annotations, bookId } = await setup();
    await annotations.addHighlight(bookId, {
      cfi: at('4,/1:0,/1:4'),
      text: 'Emma',
      style: 'green',
      note: 'The heroine',
    });

    platform.source.move('Austen/emma.epub', 'Classics/Emma (1815).epub');
    await library.scan();
    let [book] = await library.listBooks();
    expect(book!.id).toBe(bookId);
    expect((await annotations.list(bookId)).map((a) => a.note)).toEqual(['The heroine']);

    // Gone from the folder, then back: the same book, its annotations with it.
    const file = platform.source.files.get('Classics/Emma (1815).epub')!;
    platform.source.files.delete('Classics/Emma (1815).epub');
    await library.scan();
    expect(await library.listBooks()).toEqual([]);
    platform.source.files.set('Emma.epub', file);
    await library.scan();
    [book] = await library.listBooks();
    expect(book!.id).toBe(bookId);
    expect((await annotations.list(bookId)).map((a) => a.text)).toEqual(['Emma']);
  });
});

describe('annotations to export', () => {
  it('gives the books that have some, by title, or the one asked for; not removed ones', async () => {
    const platform = await createFakeLibraryPlatform(
      {
        ...BOOKS,
        zola: { title: 'Zola', authors: [{ name: 'Émile Zola', sortName: null, role: 'aut' }] },
      },
      { 'emma.epub': 'emma', 'pride.epub': 'pride', 'zola.epub': 'zola' },
    );
    const library = createLibrary(platform);
    await library.scan();
    const books = await library.listBooks();
    const id = (title: string) => books.find((b) => b.title === title)!.id;
    const { annotations } = library;
    await annotations.addBookmark(id('Zola'), { cfi: at('2/1:0'), text: 'Germinal' });
    await annotations.addHighlight(id('Emma'), {
      cfi: at('8,/1:0,/1:4'),
      text: 'Last',
      style: 'pink',
    });
    await annotations.addHighlight(id('Emma'), {
      cfi: at('4,/1:0,/1:5'),
      text: 'First',
      style: 'blue',
    });

    const all = await annotations.exportable();
    expect(all.map((b) => [b.title, b.authors, b.annotations.map((a) => a.text)])).toEqual([
      ['Emma', [], ['First', 'Last']],
      ['Zola', ['Émile Zola'], ['Germinal']],
    ]);
    expect((await annotations.exportable(id('Zola'))).map((b) => b.title)).toEqual(['Zola']);

    await library.removeBooks([id('Zola')], true);
    expect((await annotations.exportable()).map((b) => b.title)).toEqual(['Emma']);
  });
});
