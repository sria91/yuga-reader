import { defaultReaderSettings } from '@yuga/reader';
import { describe, expect, it } from 'vitest';
import { createFakePlatform, fakeFile, fakeThumbnail } from '../test/fakePlatform.ts';
import { createLibrary, sortTitle, titleFromFileName } from './library.ts';

const COVER = new Uint8Array([0xff, 0xd8, 1, 2]);
const SVG_COVER = new TextEncoder().encode('<svg/>');

const BOOKS = {
  pride: {
    title: 'Pride and Prejudice',
    language: 'en',
    authors: [{ name: 'Jane Austen', sortName: 'Austen, Jane', role: 'aut' }],
    series: { name: 'Classics', index: 2 },
    cover: { path: 'OEBPS/cover.jpg', mediaType: 'image/jpeg' },
    coverBytes: COVER,
  },
  emma: {
    title: 'Emma',
    authors: [
      { name: 'Jane Austen', sortName: null, role: null },
      { name: 'An Editor', sortName: null, role: 'edt' },
    ],
  },
  untitled: {},
  svgCover: {
    title: 'Vector',
    cover: { path: 'cover.svg', mediaType: 'image/svg+xml' },
    coverBytes: SVG_COVER,
  },
  oddCover: {
    title: 'Odd',
    cover: { path: 'cover.tiff', mediaType: 'image/tiff' },
    coverBytes: SVG_COVER,
  },
};

async function setup() {
  const platform = await createFakePlatform(BOOKS);
  return { platform, library: createLibrary(platform) };
}

describe('library', () => {
  it('imports a book with metadata, authors, series, cover and search row', async () => {
    const { platform, library } = await setup();
    const [result] = await library.importBooks([fakeFile('pride.epub', 'pride')]);
    expect(result).toMatchObject({ status: 'imported', title: 'Pride and Prejudice' });
    const bookId = result!.status === 'imported' ? result!.bookId : '';

    const [book] = await platform.db.select('SELECT * FROM books');
    expect(book).toMatchObject({
      id: bookId,
      content_hash: 'hash:pride',
      title: 'Pride and Prejudice',
      sort_title: 'pride and prejudice',
      language: 'en',
      file_path: `books/${bookId}.epub`,
      cover_path: `covers/${bookId}.jpg`,
      file_size: 5,
      layout: 'reflowable',
    });
    expect(new TextDecoder().decode(platform.storage.files.get(`books/${bookId}.epub`))).toBe(
      'pride',
    );
    expect(Array.from(platform.storage.files.get(`covers/${bookId}.jpg`)!)).toEqual(
      Array.from(fakeThumbnail(COVER)),
    );
    expect(await platform.db.select('SELECT name, sort_name FROM authors')).toEqual([
      { name: 'Jane Austen', sort_name: 'Austen, Jane' },
    ]);
    expect(await platform.db.select('SELECT idx FROM book_series')).toEqual([{ idx: 2 }]);
    expect(
      await platform.db.select('SELECT book_id FROM books_fts WHERE books_fts MATCH ?', ['austen']),
    ).toEqual([{ book_id: bookId }]);
    expect(await platform.db.select('SELECT status FROM reading_state')).toEqual([
      { status: 'unread' },
    ]);
  });

  it('lists books newest first with primary authors and covers', async () => {
    const { library } = await setup();
    await library.importBooks([fakeFile('pride.epub', 'pride'), fakeFile('emma.epub', 'emma')]);
    const books = await library.listBooks();
    expect(books.map((b) => [b.title, b.authors, b.progressPct])).toEqual([
      ['Emma', 'Jane Austen', 0],
      ['Pride and Prejudice', 'Jane Austen', 0],
    ]);
    expect(books[1]!.coverPath).toMatch(/^covers\/.+\.jpg$/);
    const cover = await library.readCover(books[1]!.coverPath!);
    expect(cover?.type).toBe('image/jpeg');
    expect(Array.from(new Uint8Array(await cover!.arrayBuffer()))).toEqual(
      Array.from(fakeThumbnail(COVER)),
    );
  });

  it('keeps a cover the core cannot thumbnail if browsers can show it', async () => {
    const { platform, library } = await setup();
    const [result] = await library.importBooks([fakeFile('v.epub', 'svgCover')]);
    const bookId = result!.status === 'imported' ? result!.bookId : '';
    const [book] = await library.listBooks();
    expect(book!.coverPath).toBe(`covers/${bookId}.svg`);
    expect(platform.storage.files.get(`covers/${bookId}.svg`)).toEqual(SVG_COVER);
    expect((await library.readCover(book!.coverPath!))?.type).toBe('image/svg+xml');
  });

  it('imports without a cover it can neither thumbnail nor show', async () => {
    const { platform, library } = await setup();
    const [result] = await library.importBooks([fakeFile('o.epub', 'oddCover')]);
    expect(result).toMatchObject({ status: 'imported' });
    expect((await library.listBooks())[0]!.coverPath).toBeNull();
    expect([...platform.storage.files.keys()].filter((p) => p.startsWith('covers/'))).toEqual([]);
  });

  it('shares an author row between books', async () => {
    const { platform, library } = await setup();
    await library.importBooks([fakeFile('pride.epub', 'pride'), fakeFile('emma.epub', 'emma')]);
    expect(await platform.db.select('SELECT count(*) AS n FROM authors')).toEqual([{ n: 2 }]);
    expect(await platform.db.select('SELECT role FROM book_authors ORDER BY role')).toEqual([
      { role: 'aut' },
      { role: 'aut' },
      { role: 'edt' },
    ]);
  });

  it('detects duplicates by content hash', async () => {
    const { platform, library } = await setup();
    const [first] = await library.importBooks([fakeFile('pride.epub', 'pride')]);
    const [again] = await library.importBooks([fakeFile('copy of pride.epub', 'pride')]);
    expect(again).toMatchObject({
      status: 'duplicate',
      bookId: first!.status === 'imported' ? first!.bookId : '',
    });
    expect(platform.storage.files.size).toBe(2);
  });

  it('reports unreadable files without stopping the batch', async () => {
    const { library } = await setup();
    const results = await library.importBooks([
      fakeFile('notes.pdf', '%PDF'),
      fakeFile('emma.epub', 'emma'),
    ]);
    expect(results.map((r) => r.status)).toEqual(['failed', 'imported']);
    expect(results[0]).toMatchObject({ fileName: 'notes.pdf', error: 'not a ZIP archive' });
  });

  it('falls back to the file name for a book without a title', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('My_Notes.epub', 'untitled')]);
    expect(r).toMatchObject({ status: 'imported', title: 'My Notes' });
  });

  it('removes stored files when the database write fails', async () => {
    const { platform, library } = await setup();
    const batch = platform.db.batch;
    platform.db.batch = () => Promise.reject(new Error('disk full'));
    const [r] = await library.importBooks([fakeFile('pride.epub', 'pride')]);
    platform.db.batch = batch;
    expect(r).toMatchObject({ status: 'failed', error: 'disk full' });
    expect(platform.storage.files.size).toBe(0);
    expect(await library.listBooks()).toEqual([]);
  });

  it('reads book bytes back by id', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
    const bytes = await library.readBookBytes(r!.status === 'imported' ? r!.bookId : '');
    expect(new TextDecoder().decode(bytes)).toBe('emma');
    await expect(library.readBookBytes('missing')).rejects.toThrow('No book');
  });
});

describe('reading position', () => {
  it('starts unread, then saves and restores the CFI and progress', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
    const bookId = r!.status === 'imported' ? r!.bookId : '';
    expect(await library.getReadingState(bookId)).toEqual({
      cfi: null,
      progressPct: 0,
      status: 'unread',
    });

    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.1234 });
    expect(await library.getReadingState(bookId)).toEqual({
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      progressPct: 12.34,
      status: 'reading',
    });
    expect((await library.listBooks())[0]!.progressPct).toBe(12.34);
  });

  it('marks a book finished at the end and keeps it finished on re-reads', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
    const bookId = r!.status === 'imported' ? r!.bookId : '';
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/20!/4/2/1:0)', fraction: 0.999 });
    expect((await library.getReadingState(bookId))!.status).toBe('finished');
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/2!/4/2/1:0)', fraction: 0.01 });
    expect(await library.getReadingState(bookId)).toMatchObject({
      status: 'finished',
      progressPct: 1,
    });
  });

  it('clamps out-of-range fractions', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
    const bookId = r!.status === 'imported' ? r!.bookId : '';
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/2!)', fraction: 1.7 });
    expect((await library.getReadingState(bookId))!.progressPct).toBe(100);
  });

  it('finds books by id', async () => {
    const { library } = await setup();
    const [r] = await library.importBooks([fakeFile('emma.epub', 'emma')]);
    expect(await library.getBook(r!.status === 'imported' ? r!.bookId : '')).toMatchObject({
      title: 'Emma',
    });
    expect(await library.getBook('missing')).toBeNull();
  });
});

describe('reader settings', () => {
  it('defaults until saved, then round-trips', async () => {
    const { library } = await setup();
    expect(await library.getReaderSettings()).toEqual(defaultReaderSettings);
    const dark = { ...defaultReaderSettings, theme: 'dark' as const, fontScale: 130 };
    expect(await library.saveReaderSettings(dark)).toEqual(dark);
    expect(await library.getReaderSettings()).toEqual(dark);
    await library.saveReaderSettings({ ...dark, flow: 'scrolled' });
    expect((await library.getReaderSettings()).flow).toBe('scrolled');
  });

  it('stores only valid values and survives corrupt rows', async () => {
    const { platform, library } = await setup();
    const saved = await library.saveReaderSettings({ ...defaultReaderSettings, fontScale: 9000 });
    expect(saved.fontScale).toBe(250);
    await platform.db.execute("UPDATE settings SET value_json = '{not json' WHERE key = 'reader'");
    expect(await library.getReaderSettings()).toEqual(defaultReaderSettings);
  });
});

describe('sortTitle', () => {
  it('strips English leading articles only', () => {
    expect(sortTitle('The Hobbit', 'en-GB')).toBe('hobbit');
    expect(sortTitle('A Tale of Two Cities', null)).toBe('tale of two cities');
    expect(sortTitle('Die Verwandlung', 'de')).toBe('die verwandlung');
    expect(sortTitle('Theory', 'en')).toBe('theory');
  });
});

describe('titleFromFileName', () => {
  it('drops the extension and underscores', () => {
    expect(titleFromFileName('War_and_Peace.EPUB')).toBe('War and Peace');
    expect(titleFromFileName('.epub')).toBe('Untitled');
  });

  it('treats a missing or empty cover file as no cover', async () => {
    const { platform, library } = await setup();
    await library.importBooks([fakeFile('pride.epub', 'pride')]);
    const [book] = await library.listBooks();
    platform.storage.files.set(book!.coverPath!, new Uint8Array());
    expect(await library.readCover(book!.coverPath!)).toBeNull();
    platform.storage.files.delete(book!.coverPath!);
    expect(await library.readCover(book!.coverPath!)).toBeNull();
  });
});
