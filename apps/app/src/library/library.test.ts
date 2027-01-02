import { defaultReaderSettings } from '@yuga/reader';
import { describe, expect, it, vi } from 'vitest';
import { calibreBook, createFakeLibraryPlatform, fakeThumbnail } from '../test/fakePlatform.ts';
import { drawPdfCoversLater, onPdfCover } from './pdfCovers.ts';
import { NOT_DOWNLOADED, type CalibreBook } from '../platform/types.ts';
import {
  authorSortName,
  BookEditError,
  BookUnavailableError,
  CalibreImportError,
  createLibrary,
  defaultLibraryView,
  duplicateKey,
  ftsQuery,
  LAST_SCAN,
  sortTitle,
  titleFromFileName,
  type LastScan,
  type Library,
} from './library.ts';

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

async function setup(files: Record<string, string> = {}) {
  const platform = await createFakeLibraryPlatform(BOOKS, files);
  return { platform, library: createLibrary(platform) };
}

/** A library scanned once, and the id of each book by path. */
async function scanned(files: Record<string, string>) {
  const { platform, library } = await setup(files);
  const summary = await library.scan();
  const rows = await platform.db.select<{ id: string; file_path: string }>(
    'SELECT id, file_path FROM books',
  );
  const ids = Object.fromEntries(rows.map((r) => [r.file_path, r.id]));
  return { platform, library, summary, ids };
}

const titles = async (library: Library) => (await library.listBooks()).map((b) => b.title).sort();

describe('library scan', () => {
  it('adds a book with metadata, authors, series, cover and search row, reading it in place', async () => {
    const { platform, summary, ids } = await scanned({ 'Austen/pride.epub': 'pride' });
    expect(summary).toEqual({
      added: 1,
      restored: 0,
      removed: 0,
      unchanged: 0,
      duplicates: [],
      failed: [],
    });
    const bookId = ids['Austen/pride.epub']!;
    const [book] = await platform.db.select('SELECT * FROM books');
    expect(book).toMatchObject({
      id: bookId,
      content_hash: 'hash:pride',
      title: 'Pride and Prejudice',
      sort_title: 'pride and prejudice',
      language: 'en',
      file_path: 'Austen/pride.epub',
      file_ref: 'Austen/pride.epub',
      file_size: 5,
      file_mtime: platform.source.files.get('Austen/pride.epub')!.modifiedMs,
      missing_at: null,
      cover_path: `covers/${bookId}.jpg`,
      layout: 'reflowable',
    });
    // Only the cover thumbnail is stored by the app; the book stays in the folder.
    expect([...platform.storage.files.keys()]).toEqual([`covers/${bookId}.jpg`]);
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

  it('lists each book with its series and when it was last opened', async () => {
    const { library, ids } = await scanned({ 'pride.epub': 'pride', 'emma.epub': 'emma' });
    await library.saveReadingPosition(ids['pride.epub']!, { cfi: 'epubcfi(/6/2)', fraction: 0.5 });
    const books = await library.listBooks({ sort: 'title' });
    expect(
      books.map(({ title, series, lastOpenedAt, progressPct }) => ({
        title,
        series,
        opened: lastOpenedAt !== null,
        progressPct,
      })),
    ).toEqual([
      { title: 'Emma', series: null, opened: false, progressPct: 0 },
      {
        title: 'Pride and Prejudice',
        series: { name: 'Classics', index: 2 },
        opened: true,
        progressPct: 50,
      },
    ]);
  });

  it('reads only new or changed files on a rescan', async () => {
    const { platform, library } = await scanned({ 'pride.epub': 'pride', 'emma.epub': 'emma' });
    platform.source.reads.length = 0;
    expect(await library.scan()).toMatchObject({ added: 0, removed: 0, unchanged: 2 });
    expect(platform.source.reads).toEqual([]);

    platform.source.put('Later/untitled.epub', 'untitled');
    platform.source.put('emma.epub', 'emma'); // touched: same content, new time
    expect(await library.scan()).toMatchObject({ added: 1, unchanged: 2 });
    expect(platform.source.reads.sort()).toEqual(['Later/untitled.epub', 'emma.epub']);
  });

  it('hides a removed book, keeping its reading position for when it comes back', async () => {
    const { platform, library, ids } = await scanned({
      'pride.epub': 'pride',
      'emma.epub': 'emma',
    });
    const emma = ids['emma.epub']!;
    await library.saveReadingPosition(emma, { cfi: 'epubcfi(/6/4!/4/2/1:0)', fraction: 0.4 });

    platform.source.files.delete('emma.epub');
    expect(await library.scan()).toMatchObject({ removed: 1, unchanged: 1 });
    expect(await titles(library)).toEqual(['Pride and Prejudice']);
    expect(await library.getBook(emma)).toBeNull();

    // Back under another name, in another folder: same book, same place.
    platform.source.put('Austen/Emma (1815).epub', 'emma');
    expect(await library.scan()).toMatchObject({ restored: 1, added: 0 });
    expect(await library.getBook(emma)).toMatchObject({ title: 'Emma' });
    expect(await library.getReadingState(emma)).toMatchObject({
      cfi: 'epubcfi(/6/4!/4/2/1:0)',
      progressPct: 40,
    });
    expect(new TextDecoder().decode(await library.readBookBytes(emma))).toBe('emma');
  });

  it('follows a book moved within the folder', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    platform.source.move('pride.epub', 'Classics/pride.epub');
    expect(await library.scan()).toMatchObject({ added: 0, removed: 0, restored: 0, unchanged: 1 });
    const [row] = await platform.db.select('SELECT id, file_path, file_ref FROM books');
    expect(row).toEqual({
      id: ids['pride.epub'],
      file_path: 'Classics/pride.epub',
      file_ref: 'Classics/pride.epub',
    });
  });

  it('treats different content at the same path as a new book', async () => {
    const { platform, library, ids } = await scanned({ 'book.epub': 'pride' });
    platform.source.put('book.epub', 'emma');
    expect(await library.scan()).toMatchObject({ added: 1, removed: 1 });
    expect(await titles(library)).toEqual(['Emma']);
    const [old] = await platform.db.select<{ missing_at: string | null }>(
      'SELECT missing_at FROM books WHERE id = ?',
      [ids['book.epub']!],
    );
    expect(old!.missing_at).not.toBeNull();
  });

  it('swaps two books that traded places', async () => {
    const { platform, library, ids } = await scanned({ 'a.epub': 'pride', 'b.epub': 'emma' });
    platform.source.put('a.epub', 'emma');
    platform.source.put('b.epub', 'pride');
    expect(await library.scan()).toMatchObject({ added: 0, removed: 0 });
    expect(await library.getBook(ids['a.epub']!)).toMatchObject({ title: 'Pride and Prejudice' });
    expect(new TextDecoder().decode(await library.readBookBytes(ids['a.epub']!))).toBe('pride');
    expect(new TextDecoder().decode(await library.readBookBytes(ids['b.epub']!))).toBe('emma');
  });

  it('keeps one book for several copies of the same file', async () => {
    const { library, summary } = await scanned({
      'pride.epub': 'pride',
      'Copies/pride copy.epub': 'pride',
    });
    const [book] = await library.listBooks();
    expect(summary).toMatchObject({
      added: 1,
      duplicates: [{ path: 'pride.epub', ref: 'pride.epub', bookId: book!.id, exact: true }],
    });
    expect(await titles(library)).toEqual(['Pride and Prejudice']);
  });

  it('deletes extra copies a scan found, keeping the book’s own file', async () => {
    const { platform, library, summary } = await scanned({
      'pride.epub': 'pride',
      'Copies/pride copy.epub': 'pride',
      'Copies/pride again.epub': 'pride',
      'emma.epub': 'emma',
    });
    const [kept] = await platform.db.select<{ file_ref: string }>(
      "SELECT file_ref FROM books WHERE content_hash = 'hash:pride'",
    );
    expect(summary.duplicates.map((d) => d.path).sort()).toHaveLength(2);
    // One copy changed since the scan: it is no longer a copy, and stays.
    const [changed, copy] = summary.duplicates;
    platform.source.put(changed!.ref, 'emma');
    expect(await library.deleteDuplicateFiles(summary.duplicates)).toEqual({
      deleted: 1,
      failed: [{ path: changed!.path, reason: 'It changed since the scan: rescan first' }],
    });
    expect(platform.source.deleted).toEqual([copy!.ref]);
    expect(platform.source.files.has(kept!.file_ref)).toBe(true);
    expect(platform.source.files.has(changed!.ref)).toBe(true);
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice']);
  });

  it('never deletes a book’s own file, or a copy that isn’t exact', async () => {
    const { platform, library, summary } = await scanned({
      'pride.epub': 'pride',
      'Copies/pride copy.epub': 'pride',
    });
    const [book] = await platform.db.select<{ id: string; file_ref: string }>(
      'SELECT id, file_ref FROM books',
    );
    const own = { path: book!.file_ref, ref: book!.file_ref, bookId: book!.id, exact: true };
    const loose = { ...summary.duplicates[0]!, exact: false };
    expect(await library.deleteDuplicateFiles([own, loose])).toEqual({
      deleted: 0,
      failed: [
        { path: own.path, reason: 'It is the book’s own file' },
        { path: loose.path, reason: 'Not the same file as the book in the library' },
      ],
    });
    expect(platform.source.deleted).toEqual([]);
  });

  it('reports unreadable and skipped files without stopping the scan', async () => {
    const { platform, library } = await setup({ 'notes.epub': '%PDF', 'emma.epub': 'emma' });
    platform.source.skipped.push({ path: 'Huge.epub', reason: 'larger than 512 MiB' });
    const summary = await library.scan();
    expect(summary.added).toBe(1);
    expect(summary.failed).toEqual([
      { path: 'Huge.epub', reason: 'larger than 512 MiB' },
      { path: 'notes.epub', reason: 'not a ZIP archive' },
    ]);
  });

  it('keeps scanning past a file that cannot be read', async () => {
    const { platform, library } = await setup({ 'a.epub': 'emma', 'b.epub': 'pride' });
    // The book is listed, then gone or unreadable by the time the scan reads it.
    const read = vi.spyOn(platform.source, 'read');
    read.mockImplementationOnce(async () => {
      throw new Error('device not ready');
    });
    const summary = await library.scan();
    expect(summary.added).toBe(1);
    expect(summary.failed).toEqual([{ path: 'a.epub', reason: 'device not ready' }]);
    expect(await titles(library)).toEqual(['Pride and Prejudice']);
  });

  it('waits on an offline cloud drive once, not for every new file, and hides nothing', async () => {
    const { platform, library } = await scanned({ 'pride.epub': 'pride' });
    // Moved, and three new books: none of them on the device.
    platform.source.move('pride.epub', 'Austen/pride.epub');
    platform.source.put('a.epub', 'emma');
    platform.source.put('b.epub', 'untitled');
    const read = vi.spyOn(platform.source, 'read').mockImplementation(async () => {
      throw new Error(NOT_DOWNLOADED);
    });
    const summary = await library.scan();
    expect(read).toHaveBeenCalledTimes(1);
    expect(summary).toMatchObject({ added: 0, removed: 0 });
    expect(summary.failed.map((f) => f.reason)).toEqual([
      NOT_DOWNLOADED,
      NOT_DOWNLOADED,
      NOT_DOWNLOADED,
    ]);
    expect(await titles(library)).toEqual(['Pride and Prejudice']);

    read.mockRestore();
    expect(await library.scan()).toMatchObject({ added: 2, removed: 0, restored: 0 });
  });

  it('keeps a changed book it cannot read now, as it was', async () => {
    const { platform, library } = await scanned({ 'emma.epub': 'emma', 'pride.epub': 'pride' });
    platform.source.put('emma.epub', 'emma'); // changed on another device
    vi.spyOn(platform.source, 'read').mockImplementationOnce(async () => {
      throw new Error('device not ready');
    });
    expect(await library.scan()).toMatchObject({ removed: 0, unchanged: 2 });
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice']);
  });

  it('hides no book when some folder could not be listed', async () => {
    const { platform, library } = await scanned({ 'emma.epub': 'emma', 'pride.epub': 'pride' });
    platform.source.files.delete('emma.epub');
    const list = platform.source.list.bind(platform.source);
    vi.spyOn(platform.source, 'list').mockImplementationOnce(async (onProgress) => ({
      ...(await list(onProgress)),
      skipped: [{ path: 'Austen', reason: 'Could not open the folder: offline' }],
      incomplete: true,
    }));
    expect(await library.scan()).toMatchObject({ removed: 0 });
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice']);
    // Listed in full again: gone.
    expect(await library.scan()).toMatchObject({ removed: 1 });
  });

  it('records whether its last scan saw the whole folder', async () => {
    const { platform, library } = await scanned({ 'emma.epub': 'emma' });
    const lastScan = async () =>
      JSON.parse(
        (
          await platform.db.select<{ value_json: string }>(
            'SELECT value_json FROM settings WHERE key = ?',
            [LAST_SCAN],
          )
        )[0]!.value_json,
      ) as LastScan;
    expect(await lastScan()).toEqual({ at: expect.any(String), complete: true });
    const list = platform.source.list.bind(platform.source);
    vi.spyOn(platform.source, 'list').mockImplementationOnce(async (onProgress) => ({
      ...(await list(onProgress)),
      incomplete: true,
    }));
    await library.scan();
    expect((await lastScan()).complete).toBe(false);
  });

  it('reads a few books at once where the platform inspects them', async () => {
    const files = {
      'a.epub': 'pride',
      'b.epub': 'emma',
      'c.epub': 'untitled',
      'd.epub': 'svgCover',
    };
    const platform = await createFakeLibraryPlatform(BOOKS, files);
    const { source, core } = platform;
    let running = 0;
    let most = 0;
    Object.assign(source, {
      async inspect(ref: string) {
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 10));
        running--;
        return { ...(await core.inspect(source.files.get(ref)!.bytes)), cover: null };
      },
    });
    expect(await createLibrary(platform).scan()).toMatchObject({ added: 4 });
    expect(most).toBe(3);
  });

  it('commits new books in groups, and keeps the rest when one will not insert', async () => {
    const { platform, library } = await setup({
      'a.epub': 'emma',
      'b.epub': 'pride',
      'c.epub': 'untitled',
    });
    const batch = platform.db.batch;
    let batches = 0;
    platform.db.batch = async (statements) => {
      batches++;
      if (statements.some((s) => s.params?.includes('hash:pride'))) throw new Error('disk full');
      return batch(statements);
    };
    const summary = await library.scan();
    expect(summary.added).toBe(2);
    expect(summary.failed).toEqual([{ path: 'b.epub', reason: 'disk full' }]);
    // One group for all three, then one try for each book to find the bad one.
    expect(batches).toBe(4);
    expect(await titles(library)).toEqual(['Emma', 'c']);
    // The failed book's cover is not left behind.
    expect([...platform.storage.files.keys()]).toEqual([]);

    // Once it can be written, the next scan adds it.
    platform.db.batch = batch;
    expect(await library.scan()).toMatchObject({ added: 1, unchanged: 2, failed: [] });
  });

  it('falls back to the file name for a book without a title', async () => {
    const { library } = await scanned({ 'Notes/My_Notes.epub': 'untitled' });
    expect(await titles(library)).toEqual(['My Notes']);
  });

  it('removes a stored cover when the database write fails', async () => {
    const { platform, library } = await setup({ 'pride.epub': 'pride' });
    const batch = platform.db.batch;
    platform.db.batch = () => Promise.reject(new Error('disk full'));
    const summary = await library.scan();
    platform.db.batch = batch;
    expect(summary.failed).toEqual([{ path: 'pride.epub', reason: 'disk full' }]);
    expect(platform.storage.files.size).toBe(0);
    expect(await library.listBooks()).toEqual([]);
  });

  it('runs one scan at a time; a second request joins the first', async () => {
    const { platform, library } = await setup({ 'pride.epub': 'pride' });
    const other = createLibrary(platform);
    const [a, b] = await Promise.all([library.scan(), other.scan()]);
    expect(a).toBe(b);
    expect(platform.source.reads).toEqual(['pride.epub']);
  });

  it('hides every book from a folder that is no longer chosen', async () => {
    const { platform, library } = await scanned({ 'pride.epub': 'pride' });
    platform.source.files.clear();
    platform.source.put('emma.epub', 'emma');
    expect(await library.scan()).toMatchObject({ added: 1, removed: 1 });
    expect(await titles(library)).toEqual(['Emma']);
  });

  it('brings back books imported before the folder library, by content', async () => {
    // Migration 0002 hides old imports; a scan that finds the same file restores them.
    const { platform, library } = await setup({ 'Books/pride.epub': 'pride' });
    await platform.db.execute(
      `INSERT INTO books (id, content_hash, title, sort_title, file_path, file_size, missing_at)
       VALUES ('old', 'hash:pride', 'Pride and Prejudice', 'pride', 'books/old.epub', 5, '2026-01-01')`,
    );
    expect(await library.scan()).toMatchObject({ restored: 1, added: 0 });
    expect(await library.getBook('old')).toMatchObject({ title: 'Pride and Prejudice' });
  });
});

describe('PDF books', () => {
  const PDF_BOOKS = {
    ...BOOKS,
    atlasPdf: {
      format: 'pdf' as const,
      epubVersion: null,
      layout: 'fixed' as const,
      title: 'Emma',
      authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }],
      spineLen: 120,
    },
    bareScan: { format: 'pdf' as const, epubVersion: null, layout: 'fixed' as const },
  };
  const formats = async (platform: Awaited<ReturnType<typeof createFakeLibraryPlatform>>) =>
    Object.fromEntries(
      (
        await platform.db.select<{ file_path: string; format: string; layout: string }>(
          'SELECT file_path, format, layout FROM books',
        )
      ).map((r) => [r.file_path, `${r.format} ${r.layout}`]),
    );

  it('adds an EPUB and a PDF of one work as two books, each marked with its format', async () => {
    const platform = await createFakeLibraryPlatform(PDF_BOOKS, {
      'Austen/Emma.epub': 'emma',
      'Austen/Emma.pdf': 'atlasPdf',
    });
    const library = createLibrary(platform);
    expect(await library.scan()).toMatchObject({ added: 2, duplicates: [], failed: [] });
    expect(await formats(platform)).toEqual({
      'Austen/Emma.epub': 'epub reflowable',
      'Austen/Emma.pdf': 'pdf fixed',
    });
    const all = await library.listBooks();
    expect(all.map((b) => `${b.title} ${b.format}`).sort()).toEqual(['Emma epub', 'Emma pdf']);
    // Not copies of one another: only books of the same format are.
    expect(await library.listBooks({ status: 'duplicates' })).toEqual([]);
    expect((await library.listBooks({ format: 'pdf' })).map((b) => b.format)).toEqual(['pdf']);
    expect((await library.listBooks({ format: 'epub' })).map((b) => b.format)).toEqual(['epub']);
  });

  it('names a PDF without a title after its file', async () => {
    const platform = await createFakeLibraryPlatform(PDF_BOOKS, {
      'Scans/Tax_Return.PDF': 'bareScan',
    });
    const library = createLibrary(platform);
    await library.scan();
    expect(await titles(library)).toEqual(['Tax Return']);
  });

  it('adds both files of a Calibre book in two formats, without reading either', async () => {
    const EPUB = 'Jane Austen/Emma (1)/Emma - Jane Austen.epub';
    const PDF = 'Jane Austen/Emma (1)/Emma - Jane Austen.pdf';
    const platform = await createFakeLibraryPlatform(PDF_BOOKS, {
      [EPUB]: 'emma',
      [PDF]: 'atlasPdf',
    });
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [
        calibreBook(EPUB, { key: 'uuid-emma', title: 'Emma' }),
        calibreBook(PDF, { key: 'uuid-emma:pdf', title: 'Emma' }),
      ],
    };
    const library = createLibrary(platform);
    expect(await library.scan()).toMatchObject({ added: 2, duplicates: [], failed: [] });
    expect(platform.source.reads).toEqual([]);
    expect(await formats(platform)).toEqual({ [EPUB]: 'epub reflowable', [PDF]: 'pdf fixed' });
  });

  it('draws a PDF’s first page as its cover, once, leaving one it can’t draw', async () => {
    const platform = await createFakeLibraryPlatform(
      { ...PDF_BOOKS, brokenPdf: { ...PDF_BOOKS.bareScan, title: 'Broken' } },
      { 'Emma.epub': 'emma', 'Emma.pdf': 'atlasPdf', 'Broken.pdf': 'brokenPdf' },
    );
    const library = createLibrary(platform);
    await library.scan();
    const before = await platform.db.select<{ file_path: string; updated_at: string }>(
      'SELECT file_path, updated_at FROM books ORDER BY file_path',
    );
    const drawn: string[] = [];
    const draw = async (bytes: Uint8Array) => {
      const text = new TextDecoder().decode(bytes);
      drawn.push(text);
      if (text === 'brokenPdf') throw new Error('Invalid PDF structure');
      return new Blob([`page 1 of ${text}`]);
    };
    const shown = vi.fn();
    const stop = onPdfCover(platform, shown);
    await drawPdfCoversLater(platform, library, draw);
    stop();
    // Only the PDFs, the EPUB's own cover kept.
    expect(drawn.sort()).toEqual(['atlasPdf', 'brokenPdf']);
    expect(shown).toHaveBeenCalledTimes(1);
    const covers = Object.fromEntries(
      (
        await platform.db.select<{ file_path: string; cover_path: string | null }>(
          'SELECT file_path, cover_path FROM books',
        )
      ).map((r) => [r.file_path, r.cover_path]),
    );
    expect(covers['Broken.pdf']).toBeNull();
    expect(covers['Emma.pdf']).toMatch(/^covers\/.+\.jpg$/);
    expect(platform.storage.files.get(covers['Emma.pdf']!)).toEqual(
      fakeThumbnail(new TextEncoder().encode('page 1 of atlasPdf')),
    );
    // Not an edit: when the books changed stays.
    expect(
      await platform.db.select('SELECT file_path, updated_at FROM books ORDER BY file_path'),
    ).toEqual(before);

    // Each tried once this session: the broken one isn't drawn again and again.
    await drawPdfCoversLater(platform, library, draw);
    expect(drawn).toHaveLength(2);
  });

  it('keeps a cover set while a PDF’s first page was being drawn', async () => {
    const platform = await createFakeLibraryPlatform(PDF_BOOKS, { 'Emma.pdf': 'atlasPdf' });
    const library = createLibrary(platform);
    await library.scan();
    const [book] = await library.listBooks();
    await drawPdfCoversLater(platform, library, async () => {
      await library.replaceCover(book!.id, new TextEncoder().encode('chosen'));
      return new Blob(['page 1']);
    });
    const [after] = await library.listBooks();
    expect(platform.storage.files.get(after!.coverPath!)).toEqual(
      fakeThumbnail(new TextEncoder().encode('chosen')),
    );
    expect([...platform.storage.files.keys()].filter((k) => k.startsWith('covers/'))).toEqual([
      after!.coverPath,
    ]);
  });
});

describe('library', () => {
  it('lists books newest first with primary authors and covers', async () => {
    const { library } = await scanned({ 'a.epub': 'pride', 'b.epub': 'emma' });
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
    const { platform, library, ids } = await scanned({ 'v.epub': 'svgCover' });
    const bookId = ids['v.epub']!;
    const [book] = await library.listBooks();
    expect(book!.coverPath).toBe(`covers/${bookId}.svg`);
    expect(platform.storage.files.get(`covers/${bookId}.svg`)).toEqual(SVG_COVER);
    expect((await library.readCover(book!.coverPath!))?.type).toBe('image/svg+xml');
  });

  it('takes a source’s own inspections, never reading the books itself', async () => {
    const files = {
      'a.epub': 'pride',
      'e.epub': 'emma',
      'v.epub': 'svgCover',
      'o.epub': 'oddCover',
      'bad.epub': 'not a book',
    };
    // How the native apps scan: the source reads, parses and thumbnails each
    // book where it is, as library_inspect does.
    const native = await createFakeLibraryPlatform(BOOKS, files);
    const { source, core } = native;
    const inspected: string[] = [];
    Object.assign(source, {
      async inspect(ref: string) {
        inspected.push(ref);
        const bytes = source.files.get(ref)!.bytes;
        const inspection = await core.inspect(bytes);
        const image = inspection.metadata.cover && (await core.extractCover(bytes));
        const thumb = image && (await core.thumbnail(image).catch(() => null));
        const cover =
          image && (thumb ? { bytes: thumb, thumbnail: true } : { bytes: image, thumbnail: false });
        return { ...inspection, cover };
      },
    });
    const nativeLibrary = createLibrary(native);
    const nativeSummary = await nativeLibrary.scan();
    const { library, summary } = await scanned(files);

    expect(source.reads).toEqual([]);
    expect(inspected.sort()).toEqual(Object.keys(files).sort());
    expect(nativeSummary).toEqual(summary);
    const shown = async (l: Library) =>
      (await l.listBooks())
        .map((b) => ({ title: b.title, authors: b.authors, cover: b.coverPath?.split('.').pop() }))
        .sort((x, y) => x.title.localeCompare(y.title));
    expect(await shown(nativeLibrary)).toEqual(await shown(library));
    expect(nativeSummary.failed.map((f) => f.path)).toEqual(['bad.epub']);
  });

  it('adds a book without a cover it can neither thumbnail nor show', async () => {
    const { platform, library } = await scanned({ 'o.epub': 'oddCover' });
    expect((await library.listBooks())[0]!.coverPath).toBeNull();
    expect(platform.storage.files.size).toBe(0);
  });

  it('shares an author row between books', async () => {
    const { platform } = await scanned({ 'a.epub': 'pride', 'b.epub': 'emma' });
    expect(await platform.db.select('SELECT count(*) AS n FROM authors')).toEqual([{ n: 2 }]);
    expect(await platform.db.select('SELECT role FROM book_authors ORDER BY role')).toEqual([
      { role: 'aut' },
      { role: 'aut' },
      { role: 'edt' },
    ]);
  });

  it('reads book bytes from the folder by id', async () => {
    const { library, ids } = await scanned({ 'emma.epub': 'emma' });
    const bytes = await library.readBookBytes(ids['emma.epub']!);
    expect(new TextDecoder().decode(bytes)).toBe('emma');
    await expect(library.readBookBytes('missing')).rejects.toThrow(BookUnavailableError);
  });

  it('hides a book whose file vanished since the last scan when it is opened', async () => {
    const { platform, library, ids } = await scanned({ 'emma.epub': 'emma' });
    platform.source.files.delete('emma.epub');
    await expect(library.readBookBytes(ids['emma.epub']!)).rejects.toThrow(
      'no longer in your library folder',
    );
    expect(await library.listBooks()).toEqual([]);
  });

  it('keeps a book listed when the folder is only waiting for permission', async () => {
    const { platform, library, ids } = await scanned({ 'emma.epub': 'emma' });
    platform.source.permission = 'prompt';
    await expect(library.readBookBytes(ids['emma.epub']!)).rejects.toThrow('Allow access');
    expect(await titles(library)).toEqual(['Emma']);
  });
});

describe('reading position', () => {
  it('starts unread, then saves and restores the CFI and progress', async () => {
    const { library, ids } = await scanned({ 'emma.epub': 'emma' });
    const bookId = ids['emma.epub']!;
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
    const { library, ids } = await scanned({ 'emma.epub': 'emma' });
    const bookId = ids['emma.epub']!;
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/20!/4/2/1:0)', fraction: 0.999 });
    expect((await library.getReadingState(bookId))!.status).toBe('finished');
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/2!/4/2/1:0)', fraction: 0.01 });
    expect(await library.getReadingState(bookId)).toMatchObject({
      status: 'finished',
      progressPct: 1,
    });
  });

  it('clamps out-of-range fractions', async () => {
    const { library, ids } = await scanned({ 'emma.epub': 'emma' });
    const bookId = ids['emma.epub']!;
    await library.saveReadingPosition(bookId, { cfi: 'epubcfi(/6/2!)', fraction: 1.7 });
    expect((await library.getReadingState(bookId))!.progressPct).toBe(100);
  });

  it('finds books by id', async () => {
    const { library, ids } = await scanned({ 'emma.epub': 'emma' });
    expect(await library.getBook(ids['emma.epub']!)).toMatchObject({
      title: 'Emma',
    });
    expect(await library.getBook('missing')).toBeNull();
  });
});

describe('listing books', () => {
  const SHELF = {
    hobbit: {
      title: 'The Hobbit',
      language: 'en',
      authors: [{ name: 'J. R. R. Tolkien', sortName: 'Tolkien, J. R. R.', role: 'aut' }],
      description: 'A journey there and back again.',
    },
    emile: {
      title: 'Émile',
      language: 'fr',
      authors: [{ name: 'Jean-Jacques Rousseau', sortName: 'Rousseau, Jean-Jacques', role: 'aut' }],
    },
    dune: {
      title: 'Dune',
      authors: [{ name: 'Frank Herbert', sortName: 'Herbert, Frank', role: 'aut' }],
      series: { name: 'Dune Chronicles', index: 1 },
    },
    anon: { title: 'Beowulf' },
  };

  /** Scanned in path order, so a.epub is the oldest book and d.epub the newest. */
  async function shelf() {
    const platform = await createFakeLibraryPlatform(SHELF, {
      'a.epub': 'hobbit',
      'b.epub': 'emile',
      'c.epub': 'dune',
      'd.epub': 'anon',
    });
    const library = createLibrary(platform);
    await library.scan();
    const books = await library.listBooks();
    const id = (title: string) => books.find((b) => b.title === title)!.id;
    return { platform, library, id };
  }

  const list = async (library: Library, query: Parameters<Library['listBooks']>[0]) =>
    (await library.listBooks(query)).map((b) => b.title);

  it('lists newest first by default', async () => {
    const { library } = await shelf();
    expect(await list(library, {})).toEqual(['Beowulf', 'Dune', 'Émile', 'The Hobbit']);
  });

  it('sorts by title, ignoring English articles and accents', async () => {
    const { library } = await shelf();
    expect(await list(library, { sort: 'title' })).toEqual([
      'Beowulf',
      'Dune',
      'Émile',
      'The Hobbit',
    ]);
  });

  it('sorts by first author, books without one last', async () => {
    const { library } = await shelf();
    expect(await list(library, { sort: 'author' })).toEqual([
      'Dune',
      'Émile',
      'The Hobbit',
      'Beowulf',
    ]);
  });

  it('sorts by most recently read, then unopened books newest first', async () => {
    const { library, id } = await shelf();
    await library.saveReadingPosition(id('The Hobbit'), { cfi: 'epubcfi(/6/2!)', fraction: 0.2 });
    await new Promise((r) => setTimeout(r, 5));
    await library.saveReadingPosition(id('Émile'), { cfi: 'epubcfi(/6/2!)', fraction: 0.2 });
    expect(await list(library, { sort: 'recent' })).toEqual([
      'Émile',
      'The Hobbit',
      'Beowulf',
      'Dune',
    ]);
  });

  it('filters by reading status', async () => {
    const { library, id } = await shelf();
    await library.saveReadingPosition(id('Dune'), { cfi: 'epubcfi(/6/2!)', fraction: 0.3 });
    await library.saveReadingPosition(id('Beowulf'), { cfi: 'epubcfi(/6/9!)', fraction: 1 });
    expect(await list(library, { status: 'reading' })).toEqual(['Dune']);
    expect(await list(library, { status: 'finished' })).toEqual(['Beowulf']);
    expect(await list(library, { status: 'unread', sort: 'title' })).toEqual([
      'Émile',
      'The Hobbit',
    ]);
  });

  it('searches title, authors, series and description by word prefix', async () => {
    const { library } = await shelf();
    expect(await list(library, { search: 'hob' })).toEqual(['The Hobbit']);
    expect(await list(library, { search: 'tolk' })).toEqual(['The Hobbit']);
    expect(await list(library, { search: 'chronicles' })).toEqual(['Dune']);
    expect(await list(library, { search: 'journey' })).toEqual(['The Hobbit']);
    // Every word must match, in any field.
    expect(await list(library, { search: 'frank dune' })).toEqual(['Dune']);
    expect(await list(library, { search: 'frank hobbit' })).toEqual([]);
  });

  it('ignores case and accents in searches', async () => {
    const { library } = await shelf();
    expect(await list(library, { search: 'EMILE' })).toEqual(['Émile']);
    expect(await list(library, { search: 'rousseau' })).toEqual(['Émile']);
  });

  it('combines a search with a filter and a sort', async () => {
    const { library, id } = await shelf();
    await library.saveReadingPosition(id('Dune'), { cfi: 'epubcfi(/6/2!)', fraction: 0.3 });
    expect(await list(library, { search: 'e', sort: 'title', status: 'unread' })).toEqual([
      'Émile',
    ]);
  });

  it('treats search syntax as text and blank searches as no search', async () => {
    const { library } = await shelf();
    for (const search of ['"', 'AND', 'hob*"', 'NEAR(', '(', '-', '  ']) {
      await expect(library.listBooks({ search })).resolves.toBeDefined();
    }
    expect(await list(library, { search: '  ' })).toHaveLength(4);
    expect(await list(library, { search: '"hobbit"' })).toEqual(['The Hobbit']);
  });

  it('leaves books no longer in the folder out of searches', async () => {
    const { platform, library } = await shelf();
    platform.source.files.delete('a.epub');
    await library.scan();
    expect(await list(library, { search: 'hobbit' })).toEqual([]);
  });

  it('keeps the sort and filter between visits, ignoring stored nonsense', async () => {
    const { platform, library } = await shelf();
    expect(await library.getLibraryView()).toEqual(defaultLibraryView);
    await library.saveLibraryView({
      sort: 'author',
      status: 'reading',
      collection: null,
      layout: 'list',
      format: null,
    });
    expect(await library.getLibraryView()).toEqual({
      sort: 'author',
      status: 'reading',
      collection: null,
      layout: 'list',
      format: null,
    });
    await library.saveLibraryView({ ...defaultLibraryView, format: 'pdf' });
    expect((await library.getLibraryView()).format).toBe('pdf');
    await platform.db.execute(
      `UPDATE settings SET value_json = '{"sort":"price","status":"reading","layout":"table","format":"mobi"}' WHERE key = 'library-view'`,
    );
    expect(await library.getLibraryView()).toEqual({
      sort: 'added',
      status: 'reading',
      collection: null,
      layout: 'grid',
      format: null,
    });
  });
});

describe('editing a book', () => {
  const edit = {
    title: 'Pride & Prejudice (Annotated)',
    authors: ['Jane Austen', 'Patricia Meyer Spacks'],
    series: { name: 'Annotated Classics', index: 3 },
    tags: ['Romance', 'Classics'],
  };

  it('shows what the file says until edited', async () => {
    const { library, ids } = await scanned({ 'Austen/pride.epub': 'pride' });
    expect(await library.getBookDetails(ids['Austen/pride.epub']!)).toEqual({
      id: ids['Austen/pride.epub'],
      title: 'Pride and Prejudice',
      authors: ['Jane Austen'],
      series: { name: 'Classics', index: 2 },
      tags: [],
      coverPath: expect.stringMatching(/^covers\//),
      filePath: 'Austen/pride.epub',
    });
    expect(await library.getBookDetails('missing')).toBeNull();
  });

  it('saves title, authors, series and tags, and lists and sorts by them', async () => {
    const { library, ids } = await scanned({ 'pride.epub': 'pride', 'emma.epub': 'emma' });
    const saved = await library.updateBook(ids['pride.epub']!, edit);
    expect(saved).toMatchObject({ ...edit, tags: ['Classics', 'Romance'] });
    expect(await library.getBookDetails(ids['pride.epub']!)).toEqual(saved);

    const [pride] = (await library.listBooks()).filter((b) => b.id === ids['pride.epub']);
    expect(pride).toMatchObject({
      title: 'Pride & Prejudice (Annotated)',
      authors: 'Jane Austen, Patricia Meyer Spacks',
    });
    expect((await library.getBook(ids['pride.epub']!))!.title).toBe(
      'Pride & Prejudice (Annotated)',
    );
    expect(await library.listTags()).toEqual(['Classics', 'Romance']);
  });

  it('updates search to match the edit', async () => {
    const { library, ids } = await scanned({ 'pride.epub': 'pride' });
    await library.updateBook(ids['pride.epub']!, edit);
    for (const search of ['annotated', 'spacks', 'romance', 'jane']) {
      expect((await library.listBooks({ search })).map((b) => b.title)).toEqual([edit.title]);
    }
    expect(await library.listBooks({ search: 'annotated classics' })).toHaveLength(1);
    await library.updateBook(ids['pride.epub']!, { ...edit, title: 'Untitled draft', tags: [] });
    expect(await library.listBooks({ search: 'romance' })).toEqual([]);
    expect(await library.listBooks({ search: 'pride' })).toEqual([]);
  });

  it('keeps contributors other than authors', async () => {
    const { platform, library, ids } = await scanned({ 'emma.epub': 'emma' });
    await library.updateBook(ids['emma.epub']!, { ...edit, authors: ['J. Austen'] });
    const roles = await platform.db.select(
      `SELECT a.name, ba.role FROM book_authors ba JOIN authors a ON a.id = ba.author_id
       ORDER BY ba.role`,
    );
    expect(roles).toEqual([
      { name: 'J. Austen', role: 'aut' },
      { name: 'An Editor', role: 'edt' },
    ]);
  });

  it('trims input, drops blanks and repeats, and reuses tags whatever their case', async () => {
    const { library, ids } = await scanned({ 'pride.epub': 'pride', 'emma.epub': 'emma' });
    await library.updateBook(ids['pride.epub']!, { ...edit, tags: ['Sci-Fi'] });
    const saved = await library.updateBook(ids['emma.epub']!, {
      title: '  Emma \n ',
      authors: [' Jane  Austen ', '', 'jane austen'],
      series: { name: '   ', index: 4 },
      tags: ['sci-fi', ' ', 'Regency', 'regency'],
    });
    expect(saved).toMatchObject({
      title: 'Emma',
      authors: ['Jane Austen'],
      series: null,
      tags: ['Regency', 'Sci-Fi'],
    });
    expect(await library.listTags()).toEqual(['Regency', 'Sci-Fi']);
  });

  it('refuses a blank title or a negative series number, changing nothing', async () => {
    const { library, ids } = await scanned({ 'pride.epub': 'pride' });
    const id = ids['pride.epub']!;
    await expect(library.updateBook(id, { ...edit, title: '  ' })).rejects.toThrow(BookEditError);
    await expect(
      library.updateBook(id, { ...edit, series: { name: 'S', index: -1 } }),
    ).rejects.toThrow('can’t be negative');
    await expect(library.updateBook('missing', edit)).rejects.toThrow('no longer in your library');
    expect((await library.getBookDetails(id))!.title).toBe('Pride and Prejudice');
  });

  it('forgets names no book uses any more', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    await library.updateBook(ids['pride.epub']!, edit);
    await library.updateBook(ids['pride.epub']!, {
      title: 'P',
      authors: [],
      series: null,
      tags: ['Kept'],
    });
    expect(await platform.db.select('SELECT name FROM authors')).toEqual([]);
    expect(await platform.db.select('SELECT name FROM series')).toEqual([]);
    expect(await library.listTags()).toEqual(['Kept']);
  });

  it('keeps edits when the book is moved, rescanned, or goes missing and comes back', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    await library.updateBook(ids['pride.epub']!, edit);
    platform.source.move('pride.epub', 'Elsewhere/renamed.epub');
    await library.scan();
    platform.source.files.delete('Elsewhere/renamed.epub');
    await library.scan();
    platform.source.put('back.epub', 'pride');
    expect(await library.scan()).toMatchObject({ restored: 1 });
    expect(await library.getBookDetails(ids['pride.epub']!)).toMatchObject({
      ...edit,
      tags: ['Classics', 'Romance'],
      filePath: 'back.epub',
    });
  });

  it('replaces the cover with a thumbnail and removes the old one', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    const id = ids['pride.epub']!;
    const old = (await library.getBookDetails(id))!.coverPath!;
    const image = new Uint8Array([1, 2, 3]);
    const coverPath = await library.replaceCover(id, image);
    expect(coverPath).toMatch(new RegExp(`^covers/${id}\\.[a-z0-9]+\\.jpg$`));
    expect(platform.storage.files.get(coverPath)).toEqual(fakeThumbnail(image));
    expect(platform.storage.files.has(old)).toBe(false);
    expect((await library.listBooks())[0]!.coverPath).toBe(coverPath);
  });

  it('refuses images it cannot read, keeping the cover', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    const id = ids['pride.epub']!;
    const old = (await library.getBookDetails(id))!.coverPath;
    // The fake core cannot thumbnail images starting with "<".
    await expect(library.replaceCover(id, new TextEncoder().encode('<svg/>'))).rejects.toThrow(
      'can’t read that image',
    );
    await expect(library.replaceCover(id, new Uint8Array(32 * 1024 * 1024 + 1))).rejects.toThrow(
      'too large',
    );
    expect((await library.getBookDetails(id))!.coverPath).toBe(old);
    expect([...platform.storage.files.keys()]).toEqual([old]);
  });
});

describe('authorSortName', () => {
  it('sorts by the last name unless the name says otherwise', () => {
    expect(authorSortName('J. R. R. Tolkien')).toBe('Tolkien, J. R. R.');
    expect(authorSortName('Austen, Jane')).toBe('Austen, Jane');
    expect(authorSortName(' Homer ')).toBe('Homer');
  });
});

describe('ftsQuery', () => {
  it('quotes each word as a prefix and drops punctuation-only words', () => {
    expect(ftsQuery('  jane  aus ')).toBe('"jane"* "aus"*');
    expect(ftsQuery('say "hello" - AND')).toBe('"say"* "hello"* "AND"*');
    expect(ftsQuery('')).toBe('');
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
    expect(titleFromFileName('Tolstoy/War_and_Peace.epub')).toBe('War and Peace');
  });

  it('treats a missing or empty cover file as no cover', async () => {
    const { platform, library } = await scanned({ 'pride.epub': 'pride' });
    const [book] = await library.listBooks();
    platform.storage.files.set(book!.coverPath!, new Uint8Array());
    expect(await library.readCover(book!.coverPath!)).toBeNull();
    platform.storage.files.delete(book!.coverPath!);
    expect(await library.readCover(book!.coverPath!)).toBeNull();
  });
});

describe('bulk actions', () => {
  const FILES = { 'pride.epub': 'pride', 'emma.epub': 'emma', 'vector.epub': 'svgCover' };

  it('adds a tag to many books at once, matching an existing tag in any case', async () => {
    const { library, ids } = await scanned(FILES);
    await library.updateBook(ids['emma.epub']!, {
      ...(await library.getBookDetails(ids['emma.epub']!))!,
      tags: ['Sci-Fi'],
    });
    const all = Object.values(ids);
    expect(await library.tagBooks(all, '  sci-fi ', true)).toBe(2);
    expect(await library.listTags()).toEqual(['Sci-Fi']);
    for (const id of all) expect((await library.getBookDetails(id))!.tags).toEqual(['Sci-Fi']);
    // Search finds the new tag.
    expect((await library.listBooks({ search: 'sci' })).length).toBe(3);
    expect(await library.tagBooks(all, 'Sci-Fi', true)).toBe(0);
  });

  it('takes a tag off books, deleting it once no book has it', async () => {
    const { library, ids } = await scanned(FILES);
    const all = Object.values(ids);
    await library.tagBooks(all, 'favourite', true);
    expect(await library.tagBooks([ids['pride.epub']!], 'FAVOURITE', false)).toBe(1);
    expect((await library.getBookDetails(ids['pride.epub']!))!.tags).toEqual([]);
    expect(await library.listTags()).toEqual(['favourite']);
    expect((await library.listBooks({ search: 'favourite' })).map((b) => b.title).sort()).toEqual([
      'Emma',
      'Vector',
    ]);
    await library.tagBooks(all, 'favourite', false);
    expect(await library.listTags()).toEqual([]);
    expect(await library.tagBooks(all, 'never used', false)).toBe(0);
  });

  it('refuses a blank tag and leaves out books no longer in the folder', async () => {
    const { platform, library, ids } = await scanned(FILES);
    await expect(library.tagBooks(Object.values(ids), '   ', true)).rejects.toBeInstanceOf(
      BookEditError,
    );
    platform.source.files.delete('emma.epub');
    await library.scan();
    expect(await library.tagBooks([...Object.values(ids), 'no-such-id'], 'x', true)).toBe(2);
  });

  it('marks books finished, and unread again from the start', async () => {
    const { library, ids } = await scanned(FILES);
    const pride = ids['pride.epub']!;
    const emma = ids['emma.epub']!;
    await library.saveReadingPosition(pride, { cfi: 'epubcfi(/6/4)', fraction: 0.4 });
    await library.markBooks([pride, emma], 'finished');
    expect(await library.getReadingState(pride)).toEqual({
      cfi: 'epubcfi(/6/4)',
      progressPct: 40,
      status: 'finished',
    });
    expect((await library.getReadingState(emma))!.status).toBe('finished');
    expect((await library.listBooks({ status: 'finished' })).length).toBe(2);

    await library.markBooks([pride, emma, ids['vector.epub']!], 'unread');
    expect(await library.getReadingState(pride)).toEqual({
      cfi: null,
      progressPct: 0,
      status: 'unread',
    });
    expect((await library.listBooks({ status: 'unread' })).length).toBe(3);
    // Reading it again works as usual.
    await library.saveReadingPosition(pride, { cfi: 'epubcfi(/6/8)', fraction: 0.1 });
    expect((await library.getReadingState(pride))!.status).toBe('reading');
  });

  it('handles thousands of books in one go', async () => {
    const { library, ids } = await scanned(FILES);
    const many = [...Object.values(ids), ...Array.from({ length: 5000 }, (_, i) => `gone-${i}`)];
    expect(await library.tagBooks(many, 'big', true)).toBe(3);
    await library.markBooks(many, 'finished');
    expect((await library.listBooks({ status: 'finished' })).length).toBe(3);
  });
});

describe('archive and remove', () => {
  const FILES = { 'pride.epub': 'pride', 'emma.epub': 'emma', 'vector.epub': 'svgCover' };

  it('archives books out of the library and its collections, keeping their progress', async () => {
    const { library, ids } = await scanned(FILES);
    const pride = ids['pride.epub']!;
    const shelf = await library.collections.create('Shelf', null);
    await library.collections.setMembership(shelf.id, [pride, ids['emma.epub']!], true);
    await library.saveReadingPosition(pride, { cfi: 'epubcfi(/6/4)', fraction: 0.3 });

    await library.archiveBooks([pride], true);
    expect(await titles(library)).toEqual(['Emma', 'Vector']);
    expect((await library.listBooks({ collection: shelf.id })).map((b) => b.title)).toEqual([
      'Emma',
    ]);
    expect((await library.listBooks({ search: 'pride' })).length).toBe(0);
    expect((await library.listBooks({ status: 'archived' })).map((b) => b.title)).toEqual([
      'Pride and Prejudice',
    ]);
    // Still readable, where it left off, and kept through rescans.
    expect((await library.readBookBytes(pride)).byteLength).toBeGreaterThan(0);
    expect((await library.getReadingState(pride))!.progressPct).toBe(30);
    await library.scan();
    expect((await library.listBooks({ status: 'archived' })).length).toBe(1);

    await library.archiveBooks([pride], false);
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice', 'Vector']);
    expect((await library.listBooks({ collection: shelf.id })).length).toBe(2);
  });

  it('removes books without touching their files, and a rescan doesn’t add them back', async () => {
    const { platform, library, ids } = await scanned(FILES);
    const emma = ids['emma.epub']!;
    await library.saveReadingPosition(emma, { cfi: 'epubcfi(/6/2)', fraction: 0.5 });
    await library.removeBooks([emma], true);
    expect(await titles(library)).toEqual(['Pride and Prejudice', 'Vector']);
    expect(await library.getBook(emma)).toBeNull();
    expect(platform.source.files.has('emma.epub')).toBe(true);

    // Touched and moved while removed: followed, but not reported or listed.
    platform.source.move('emma.epub', 'Austen/emma.epub');
    platform.source.put('Austen/emma.epub', 'emma');
    expect(await library.scan()).toMatchObject({
      added: 0,
      removed: 0,
      restored: 0,
      unchanged: 2,
      failed: [],
      duplicates: [],
    });
    expect(await titles(library)).toEqual(['Pride and Prejudice', 'Vector']);
    expect((await library.listBooks({ status: 'removed' })).map((b) => b.title)).toEqual(['Emma']);

    await library.removeBooks([emma], false);
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice', 'Vector']);
    expect((await library.getBookDetails(emma))!.filePath).toBe('Austen/emma.epub');
    expect((await library.getReadingState(emma))!.progressPct).toBe(50);
  });

  it('lists a removed book only while its file is in the folder', async () => {
    const { platform, library, ids } = await scanned(FILES);
    await library.removeBooks([ids['emma.epub']!], true);
    platform.source.files.delete('emma.epub');
    expect(await library.scan()).toMatchObject({ removed: 0 });
    expect(await library.listBooks({ status: 'removed' })).toEqual([]);
  });

  it('keeps an archived book archived when it is removed and restored', async () => {
    const { library, ids } = await scanned(FILES);
    const vector = ids['vector.epub']!;
    await library.archiveBooks([vector], true);
    await library.removeBooks([vector], true);
    expect(await library.listBooks({ status: 'archived' })).toEqual([]);
    await library.removeBooks([vector], false);
    expect((await library.listBooks({ status: 'archived' })).length).toBe(1);
  });
});

describe('deleting removed books from the disk', () => {
  const FILES = { 'emma.epub': 'emma', 'Austen/pride.epub': 'pride', 'vector.epub': 'svgCover' };

  it('deletes the files of removed books, then forgets them, leaving other books alone', async () => {
    const { platform, library, ids } = await scanned(FILES);
    const emma = ids['emma.epub']!;
    const pride = ids['Austen/pride.epub']!;
    await library.saveReadingPosition(pride, { cfi: 'epubcfi(/6/2)', fraction: 0.5 });
    await library.removeBooks([pride], true);
    const cover = (
      await platform.db.select<{ cover_path: string }>(
        'SELECT cover_path FROM books WHERE id = ?',
        [pride],
      )
    )[0]!.cover_path;

    // Emma isn't removed: it is never deleted, even when asked.
    expect(await library.deleteRemovedBooks([pride, emma])).toEqual({ deleted: 1, failed: [] });
    expect(platform.source.deleted).toEqual(['Austen/pride.epub']);
    expect(platform.source.files.has('Austen/pride.epub')).toBe(false);
    expect(platform.source.files.has('emma.epub')).toBe(true);
    expect(await platform.db.select('SELECT id FROM books WHERE id = ?', [pride])).toEqual([]);
    expect(
      await platform.db.select('SELECT 1 FROM reading_state WHERE book_id = ?', [pride]),
    ).toEqual([]);
    expect(platform.storage.files.has(cover)).toBe(false);
    expect(await library.listBooks({ status: 'removed' })).toEqual([]);
    expect(await titles(library)).toEqual(['Emma', 'Vector']);
    // A rescan finds nothing to bring back.
    expect(await library.scan()).toMatchObject({ added: 0, restored: 0 });
    expect(await titles(library)).toEqual(['Emma', 'Vector']);
  });

  it('keeps a book removed when its file can’t be deleted', async () => {
    const { platform, library, ids } = await scanned(FILES);
    const emma = ids['emma.epub']!;
    await library.removeBooks([emma], true);
    platform.source.deleteError = 'Read-only folder';
    expect(await library.deleteRemovedBooks([emma])).toEqual({
      deleted: 0,
      failed: [{ title: 'Emma', reason: 'Read-only folder' }],
    });
    expect((await library.listBooks({ status: 'removed' })).map((b) => b.title)).toEqual(['Emma']);
  });

  it('refuses where the folder can’t be changed', async () => {
    const { platform, library, ids } = await scanned(FILES);
    delete (platform.source as { deleteBook?: unknown }).deleteBook;
    const bare = createLibrary(platform);
    expect(bare.canDeleteBooks).toBe(false);
    await bare.removeBooks([ids['emma.epub']!], true);
    await expect(bare.deleteRemovedBooks([ids['emma.epub']!])).rejects.toThrow(/can’t delete/);
    expect(library.canDeleteBooks).toBe(true);
  });
});

describe('possible duplicates', () => {
  const author = (name: string) => [{ name, sortName: null, role: 'aut' }];
  const COPIES = {
    a: { title: 'The Count of Monte Cristo', authors: author('Alexandre Dumas') },
    b: { title: 'Count of Monte-Cristo', authors: author('ALEXANDRE DUMAS') },
    c: { title: 'The Count of Monte Cristo', authors: author('Someone Else') },
    d: { title: 'Émile', authors: author('Jean-Jacques Rousseau') },
    e: { title: 'Emile', authors: author('Jean-Jacques Rousseau') },
    f: { title: 'Candide', authors: author('Voltaire') },
  };

  it('groups books with the same title and authors, however they are written', async () => {
    const platform = await createFakeLibraryPlatform(COPIES, {
      '1.epub': 'a',
      '2.epub': 'd',
      '3.epub': 'c',
      '4.epub': 'b',
      '5.epub': 'f',
      '6.epub': 'e',
    });
    const library = createLibrary(platform);
    await library.scan();
    const shown = await library.listBooks({ status: 'duplicates', sort: 'title' });
    expect(shown.map((b) => `${b.title} / ${b.authors}`)).toEqual([
      'The Count of Monte Cristo / Alexandre Dumas',
      'Count of Monte-Cristo / ALEXANDRE DUMAS',
      'Emile / Jean-Jacques Rousseau',
      'Émile / Jean-Jacques Rousseau',
    ]);
    // Removing one copy leaves nothing to tidy up.
    await library.removeBooks([shown[0]!.id, shown[2]!.id], true);
    expect(await library.listBooks({ status: 'duplicates' })).toEqual([]);
  });

  it('compares titles and authors loosely, authors in any order', () => {
    expect(duplicateKey('The Hobbit!', 'J. R. R. Tolkien')).toBe(
      duplicateKey('hobbit', 'j r r tolkien'),
    );
    expect(duplicateKey('Good Omens', 'Terry Pratchett, Neil Gaiman')).toBe(
      duplicateKey('Good Omens', 'Neil Gaiman, Terry Pratchett'),
    );
    expect(duplicateKey('Emma', 'Jane Austen')).not.toBe(duplicateKey('Emma', null));
    expect(duplicateKey('Emma', 'Jane Austen')).not.toBe(duplicateKey('Emma 2', 'Jane Austen'));
  });
});

describe('importing from Calibre', () => {
  const PRIDE = 'Jane Austen/Pride and Prejudice (1)/Pride and Prejudice - Jane Austen.epub';
  const EMMA = 'Jane Austen/Emma (2)/Emma - Jane Austen.epub';

  async function calibreLibrary(books: CalibreBook[]) {
    const setup = await scanned({ [PRIDE]: 'pride', [EMMA]: 'emma' });
    setup.platform.source.calibreLibrary = { libraries: [''], books };
    return setup;
  }

  it('takes Calibre’s details for the books it matches, by path', async () => {
    const { library, ids } = await calibreLibrary([
      calibreBook(PRIDE, {
        title: 'Pride & Prejudice',
        authors: ['Jane Austen', 'Tony Tanner'],
        series: { name: 'Penguin English Library', index: 12 },
        tags: ['Romance', 'classic', 'Classic'],
        description: 'It is a truth universally acknowledged…',
        publisher: 'Penguin',
      }),
      calibreBook('Someone/Not Scanned (3)/Not Scanned - Someone.epub', { title: 'Not here' }),
    ]);
    const progress: unknown[] = [];
    const summary = await library.importCalibre((p) => progress.push(p));
    expect(summary).toEqual({ updated: 1, covers: 0, notInLibrary: 1, failedCovers: [] });
    expect(progress).toEqual([{ phase: 'details', done: 1, total: 1 }]);

    expect(await library.getBookDetails(ids[PRIDE]!)).toMatchObject({
      title: 'Pride & Prejudice',
      authors: ['Jane Austen', 'Tony Tanner'],
      series: { name: 'Penguin English Library', index: 12 },
      tags: ['classic', 'Romance'],
    });
    expect((await library.listBooks({ search: 'universally' })).map((b) => b.title)).toEqual([
      'Pride & Prejudice',
    ]);
    expect((await library.listBooks({ search: 'tanner penguin' })).length).toBe(1);
    // The old series name is no longer in use.
    expect(await library.listBooks({ search: 'classics' })).toEqual([]);
    expect((await library.getBookDetails(ids[EMMA]!))!.title).toBe('Emma');
  });

  it('keeps what Calibre leaves empty', async () => {
    const { platform, library, ids } = await calibreLibrary([
      calibreBook(PRIDE, { tags: ['New'] }),
    ]);
    await library.updateBook(ids[PRIDE]!, {
      title: 'My Pride',
      authors: ['J. Austen'],
      series: { name: 'Mine', index: 1 },
      tags: ['Old'],
    });
    await library.importCalibre();
    expect(await library.getBookDetails(ids[PRIDE]!)).toMatchObject({
      title: 'My Pride',
      authors: ['J. Austen'],
      series: { name: 'Mine', index: 1 },
      tags: ['New'],
    });
    const [row] = await platform.db.select('SELECT publisher FROM books WHERE id = ?', [
      ids[PRIDE]!,
    ]);
    expect(row).toEqual({ publisher: null });
  });

  it('matches paths written in another Unicode form or case', async () => {
    const { platform, library, ids } = await scanned({ 'Émile/Émile.epub': 'emma' });
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [calibreBook('E\u0301mile/E\u0301MILE.epub', { title: 'Émile, or On Education' })],
    };
    expect((await library.importCalibre()).updated).toBe(1);
    expect((await library.getBookDetails(ids['Émile/Émile.epub']!))!.title).toBe(
      'Émile, or On Education',
    );
  });

  it('uses Calibre’s covers, and reports ones it can’t read', async () => {
    const { platform, library, ids } = await calibreLibrary([
      calibreBook(PRIDE, { cover: 'Jane Austen/Pride and Prejudice (1)/cover.jpg' }),
      calibreBook(EMMA, { cover: 'Jane Austen/Emma (2)/cover.jpg' }),
    ]);
    const before = (await library.getBookDetails(ids[PRIDE]!))!.coverPath!;
    const jpeg = new Uint8Array([0xff, 0xd8, 9, 9]);
    platform.source.others.set('Jane Austen/Pride and Prejudice (1)/cover.jpg', jpeg);

    const progress: unknown[] = [];
    expect(await library.importCalibre((p) => progress.push(p))).toEqual({
      updated: 2,
      covers: 1,
      notInLibrary: 0,
      failedCovers: ['Jane Austen/Emma (2)/cover.jpg'],
    });
    expect(progress.at(-1)).toEqual({ phase: 'covers', done: 2, total: 2 });
    const after = (await library.getBookDetails(ids[PRIDE]!))!.coverPath!;
    expect(after).not.toBe(before);
    expect(await platform.storage.read(after)).toEqual(fakeThumbnail(jpeg));
    await expect(platform.storage.read(before)).rejects.toThrow();
    expect((await library.getBookDetails(ids[EMMA]!))!.coverPath).toBeNull();
  });

  it('refuses when the folder has no Calibre books', async () => {
    const { library } = await calibreLibrary([]);
    await expect(library.importCalibre()).rejects.toThrow(CalibreImportError);
  });

  it('imports thousands of books', async () => {
    const files = Object.fromEntries(
      Array.from({ length: 1200 }, (_, i) => [
        `Author/Book ${i} (${i})/Book ${i}.epub`,
        `book ${i}`,
      ]),
    );
    const platform = await createFakeLibraryPlatform(
      Object.fromEntries(Object.values(files).map((text) => [text, { title: text }])),
      files,
    );
    const library = createLibrary(platform);
    await library.scan();
    platform.source.calibreLibrary = {
      libraries: [''],
      books: Object.keys(files).map((file, i) =>
        calibreBook(file, { title: `Calibre ${i}`, authors: [`Writer ${i % 7}`], tags: ['Shelf'] }),
      ),
    };
    const progress: { done: number }[] = [];
    expect((await library.importCalibre((p) => progress.push(p))).updated).toBe(1200);
    expect(progress.map((p) => p.done)).toEqual([200, 400, 600, 800, 1000, 1200]);
    expect(await library.listBooks({ search: 'calibre' })).toHaveLength(1200);
    expect(await library.listTags()).toEqual(['Shelf']);
  });
});

describe('stopping', () => {
  it('stops a scan between books, keeping what it added and hiding nothing', async () => {
    const { platform, library } = await scanned({ 'emma.epub': 'emma' });
    platform.source.files.delete('emma.epub');
    platform.source.put('a.epub', 'pride');
    platform.source.put('b.epub', 'untitled');
    const controller = new AbortController();
    const summary = await library.scan((p) => {
      if (p.phase === 'reading' && p.done === 1) controller.abort();
    }, controller.signal);
    expect(summary).toMatchObject({ added: 1, removed: 0, stopped: true });
    expect(await titles(library)).toEqual(['Emma', 'Pride and Prejudice']);

    expect(await library.scan()).toMatchObject({ added: 1, removed: 1 });
    expect((await library.scan()).stopped).toBeUndefined();
  });

  it('stops while a cloud drive is still listing the folder, changing nothing', async () => {
    const { platform, library } = await scanned({ 'a.epub': 'pride' });
    // A listing that never ends, as on a slow cloud drive.
    platform.source.list = () => new Promise(() => {});
    const controller = new AbortController();
    const scan = library.scan(undefined, controller.signal);
    controller.abort();
    expect(await scan).toMatchObject({ added: 0, removed: 0, stopped: true });
    expect((await library.listBooks()).map((b) => b.title)).toEqual(['Pride and Prejudice']);
  });

  it('gives up the books a stopped scan is still waiting for from the drive', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, {
      'a.epub': 'pride',
      'b.epub': 'emma',
    });
    const cancelled = vi.fn(async () => {});
    const controller = new AbortController();
    Object.assign(platform.source, {
      // Downloads that never end, as a large book on a slow drive.
      inspect: () => {
        controller.abort();
        return new Promise(() => {});
      },
      cancelInspections: cancelled,
    });
    const library = createLibrary(platform);
    expect(await library.scan(undefined, controller.signal)).toMatchObject({
      added: 0,
      stopped: true,
    });
    expect(cancelled).toHaveBeenCalledTimes(1);
    // A scan that isn't stopped gives nothing up.
    cancelled.mockClear();
    Object.assign(platform.source, { inspect: undefined });
    await library.scan();
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('stops while Calibre’s details are still coming from a cloud drive', async () => {
    const platform = await createFakeLibraryPlatform(BOOKS, { 'a.epub': 'pride' });
    platform.source.calibreLibrary = { libraries: [''], books: [] };
    const controller = new AbortController();
    platform.source.calibre!.books = () => {
      controller.abort();
      return new Promise(() => {});
    };
    const library = createLibrary(platform);
    expect(await library.scan(undefined, controller.signal)).toMatchObject({
      added: 0,
      stopped: true,
    });
    expect(platform.source.reads).toEqual([]);
  });

  it('stops an import between covers, keeping the details and covers done', async () => {
    const { platform, library, ids } = await scanned({
      'pride.epub': 'pride',
      'emma.epub': 'emma',
    });
    const cover = (file: string) =>
      calibreBook(file, { cover: `${file}.jpg`, title: `${file} (Calibre)` });
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [cover('emma.epub'), cover('pride.epub')],
    };
    platform.source.others.set('emma.epub.jpg', new Uint8Array([0xff, 0xd8, 1]));
    platform.source.others.set('pride.epub.jpg', new Uint8Array([0xff, 0xd8, 2]));
    const controller = new AbortController();
    const summary = await library.importCalibre((p) => {
      if (p.phase === 'covers') controller.abort();
    }, controller.signal);
    expect(summary).toEqual({
      updated: 2,
      covers: 1,
      notInLibrary: 0,
      failedCovers: [],
      stopped: true,
    });
    expect((await library.getBookDetails(ids['pride.epub']!))!.title).toBe('pride.epub (Calibre)');
  });

  it('stops an import before it starts', async () => {
    const { platform, library, ids } = await scanned({ 'pride.epub': 'pride' });
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [calibreBook('pride.epub', { title: 'Changed' })],
    };
    const controller = new AbortController();
    controller.abort();
    expect(await library.importCalibre(undefined, controller.signal)).toMatchObject({
      updated: 0,
      stopped: true,
    });
    expect((await library.getBookDetails(ids['pride.epub']!))!.title).toBe('Pride and Prejudice');
  });
});

describe('scanning a Calibre library', () => {
  const EMMA_FILE = 'Jane Austen/Emma (1)/Emma - Jane Austen.epub';
  const EMMA_COVER = 'Jane Austen/Emma (1)/cover.jpg';
  const emma = calibreBook(EMMA_FILE, {
    key: 'uuid-emma',
    title: 'The Emma',
    authors: ['Jane Austen'],
    series: { name: 'Novels', index: 4 },
    tags: ['Classic'],
    description: 'Handsome, clever, and rich.',
    publisher: 'Penguin',
    language: 'eng',
    cover: EMMA_COVER,
  });

  async function calibreFolder() {
    const { platform, library } = await setup({ [EMMA_FILE]: 'emma', 'loose.epub': 'pride' });
    platform.source.calibreLibrary = { libraries: [''], books: [emma] };
    platform.source.others.set(EMMA_COVER, new Uint8Array([0xff, 0xd8, 7]));
    return { platform, library };
  }
  const idOf = async (platform: Awaited<ReturnType<typeof calibreFolder>>['platform']) =>
    (
      await platform.db.select<{ id: string }>('SELECT id FROM books WHERE content_hash = ?', [
        'calibre:uuid-emma',
      ])
    )[0]!.id;

  it('adds the books Calibre lists from metadata.db, without reading them', async () => {
    const { platform, library } = await calibreFolder();
    expect(await library.scan()).toMatchObject({ added: 2, failed: [] });
    // The loose book is read; Calibre's only has its cover read.
    expect(platform.source.reads.sort()).toEqual([EMMA_COVER, 'loose.epub']);

    const id = await idOf(platform);
    const details = await library.getBookDetails(id);
    expect(details).toMatchObject({
      title: 'The Emma',
      authors: ['Jane Austen'],
      series: { name: 'Novels', index: 4 },
      tags: ['Classic'],
      filePath: EMMA_FILE,
    });
    expect(await platform.storage.read(details!.coverPath!)).toEqual(
      fakeThumbnail(new Uint8Array([0xff, 0xd8, 7])),
    );
    const [row] = await platform.db.select(
      'SELECT language, publisher, description, sort_title FROM books WHERE id = ?',
      [id],
    );
    expect(row).toEqual({
      language: 'en',
      publisher: 'Penguin',
      description: 'Handsome, clever, and rich.',
      sort_title: 'emma',
    });
    expect((await library.listBooks({ search: 'clever classic' })).map((b) => b.id)).toEqual([id]);

    // Opening it reads the file, as for any book.
    expect(new TextDecoder().decode(await library.readBookBytes(id))).toBe('emma');
  });

  it('keeps the book when Calibre changes or moves its file, reading nothing', async () => {
    const { platform, library } = await calibreFolder();
    await library.scan();
    const id = await idOf(platform);
    await library.saveReadingPosition(id, { cfi: 'epubcfi(/6/4)', fraction: 0.5 });

    // Calibre embeds its details in the file: new content, same book.
    platform.source.put(EMMA_FILE, 'emma, with metadata embedded');
    platform.source.reads.length = 0;
    expect(await library.scan()).toMatchObject({ added: 0, removed: 0, unchanged: 2 });
    expect(platform.source.reads).toEqual([]);

    // Calibre renames the book's folder after a title change.
    const moved = 'Jane Austen/Emma, Revised (1)/Emma, Revised - Jane Austen.epub';
    platform.source.move(EMMA_FILE, moved);
    platform.source.calibreLibrary.books = [{ ...emma, file: moved, cover: null }];
    expect(await library.scan()).toMatchObject({ added: 0, removed: 0 });
    expect(platform.source.reads).toEqual([]);
    expect(await library.getBookDetails(id)).toMatchObject({ filePath: moved });
    expect(await library.getReadingState(id)).toMatchObject({ progressPct: 50 });
  });

  it('reads the books instead when metadata.db can’t be read', async () => {
    const { platform, library } = await calibreFolder();
    platform.source.calibre.books = async () => {
      throw new Error('database is locked');
    };
    const summary = await library.scan();
    expect(summary.added).toBe(2);
    expect(summary.failed).toEqual([{ path: 'metadata.db', reason: 'database is locked' }]);
    expect(platform.source.reads.sort()).toEqual([EMMA_FILE, 'loose.epub']);
  });

  it('stops while adding Calibre’s books, keeping those added', async () => {
    const { platform, library } = await setup({ 'a.epub': 'emma', 'b.epub': 'pride' });
    platform.source.calibreLibrary = {
      libraries: [''],
      books: [calibreBook('a.epub', { title: 'A' }), calibreBook('b.epub', { title: 'B' })],
    };
    const controller = new AbortController();
    const summary = await library.scan((p) => {
      if (p.phase === 'reading' && p.done === 1) controller.abort();
    }, controller.signal);
    expect(summary).toMatchObject({ added: 1, stopped: true });
    expect(await titles(library)).toEqual(['A']);
    expect(platform.source.reads).toEqual([]);
  });
});
