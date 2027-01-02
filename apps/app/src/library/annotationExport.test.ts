import type { Cfi } from '@yuga/reader';
import { describe, expect, it } from 'vitest';
import type { Annotation } from './annotations.ts';
import {
  annotationsJson,
  bookFile,
  bookMarkdown,
  fileStem,
  libraryFile,
  pageOf,
  type ExportBook,
} from './annotationExport.ts';

const at = new Date('2026-12-25T10:00:00Z');
let n = 0;
const annotation = (over: Partial<Annotation>): Annotation => ({
  id: `a${n++}`,
  bookId: 'emma',
  kind: 'highlight',
  cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:10)' as Cfi,
  text: 'Emma Woodhouse, handsome, clever, and rich',
  style: 'yellow',
  note: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const emma: ExportBook = {
  id: 'emma',
  title: 'Emma',
  authors: ['Jane Austen'],
  annotations: [
    annotation({ style: 'yellow' }),
    annotation({ style: 'underline', note: 'Her three gifts.', updatedAt: '2026-12-03T00:00:00Z' }),
    annotation({
      cfi: 'epubcfi(/6/4!/4/8,/1:0,/1:5)' as Cfi,
      text: '# Not a heading\n- nor a list',
      style: 'blue',
    }),
    annotation({
      kind: 'bookmark',
      cfi: 'epubcfi(/6/6!/4/2/1:0)' as Cfi,
      text: 'Chapter Two. Mr. Weston',
      style: null,
    }),
  ],
};

describe('bookMarkdown', () => {
  it('gives each passage once, with its styles and note, then the bookmarks', () => {
    expect(bookMarkdown(emma, at)).toBe(
      [
        '# Emma',
        '',
        'Jane Austen',
        '',
        '*2 highlights, 1 note, 1 bookmark. Exported from Yuga Reader on 2026-12-25.*',
        '',
        '---',
        '',
        '> Emma Woodhouse, handsome, clever, and rich',
        '',
        '*Yellow · Underline*',
        '',
        'Her three gifts.',
        '',
        '---',
        '',
        '> \\# Not a heading',
        '> \\- nor a list',
        '',
        '*Blue*',
        '',
        '## Bookmarks',
        '',
        '- Chapter Two. Mr. Weston…',
        '',
      ].join('\n'),
    );
  });
});

describe('annotationsJson', () => {
  it('keeps every field, a passage at a time', () => {
    const json = JSON.parse(annotationsJson([emma], at));
    expect(json).toMatchObject({ format: 'yuga-reader-annotations', version: 1 });
    expect(json.exportedAt).toBe('2026-12-25T10:00:00.000Z');
    const [book] = json.books;
    expect(book).toMatchObject({ title: 'Emma', authors: ['Jane Austen'] });
    expect(book.annotations).toHaveLength(3);
    expect(book.annotations[0]).toEqual({
      kind: 'highlight',
      text: 'Emma Woodhouse, handsome, clever, and rich',
      cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:10)',
      styles: ['yellow', 'underline'],
      note: 'Her three gifts.',
      createdAt: '2026-12-01T00:00:00Z',
      updatedAt: '2026-12-03T00:00:00Z',
    });
    expect(book.annotations[2]).not.toHaveProperty('styles');
  });
});

describe('PDF books', () => {
  const atlas: ExportBook = {
    id: 'atlas',
    title: 'Atlas',
    format: 'pdf',
    authors: [],
    annotations: [
      annotation({ bookId: 'atlas', cfi: 'epubcfi(/6/4!/4/2,/1:0,/1:5)' as Cfi, text: 'A storm' }),
      annotation({
        bookId: 'atlas',
        kind: 'bookmark',
        cfi: 'epubcfi(/6/6!/4/2/1:0)' as Cfi,
        text: 'Chapter Three',
        style: null,
      }),
    ],
  };

  it('reads a page from a PDF CFI', () => {
    expect(pageOf('epubcfi(/6/2!/4/2/1:0)')).toBe(1);
    expect(pageOf('epubcfi(/6/24)')).toBe(12);
    expect(pageOf('not a cfi')).toBeNull();
  });

  it('gives each passage’s page, in Markdown and JSON', () => {
    const markdown = bookMarkdown(atlas, at);
    expect(markdown).toContain('*Yellow · p. 2*');
    expect(markdown).toContain('- Chapter Three… (p. 3)');
    const [book] = JSON.parse(annotationsJson([atlas], at)).books;
    expect(book.annotations.map((a: { page: number }) => a.page)).toEqual([2, 3]);
  });

  it('gives pages as the PDF numbers them, when known', () => {
    const labelled = { ...atlas, pageLabels: ['i', '1', '2'] };
    expect(bookMarkdown(labelled, at)).toContain('*Yellow · p. 1*');
    expect(bookMarkdown(labelled, at)).toContain('- Chapter Three… (p. 2)');
    const [book] = JSON.parse(annotationsJson([labelled], at)).books;
    expect(
      book.annotations.map((a: { page: number; pageLabel: string }) => [a.page, a.pageLabel]),
    ).toEqual([
      [2, '1'],
      [3, '2'],
    ]);
  });

  it('gives no pages for an EPUB', () => {
    expect(bookMarkdown(emma, at)).not.toContain('p. ');
    const [book] = JSON.parse(annotationsJson([emma], at)).books;
    expect(book.annotations[0]).not.toHaveProperty('page');
  });
});

describe('file names', () => {
  it('names a book’s file by title and first author, safely', () => {
    expect(fileStem(emma)).toBe('Emma - Jane Austen');
    expect(fileStem({ title: 'What? A/B: "C"', authors: [] })).toBe('What- A-B- -C-');
    expect(fileStem({ title: '...', authors: [] })).toBe('Annotations');
    expect(bookFile(emma, 'markdown', at)).toMatchObject({
      name: 'Emma - Jane Austen.md',
      mime: 'text/markdown',
    });
    expect(bookFile(emma, 'json', at).name).toBe('Emma - Jane Austen.json');
  });

  it('exports the library as a zip of Markdown files, names kept apart', () => {
    const file = libraryFile([emma, { ...emma, id: 'emma2' }], 'markdown', at);
    expect(file).toMatchObject({
      name: 'Yuga Reader annotations 2026-12-25.zip',
      mime: 'application/zip',
    });
    const text = new TextDecoder('latin1').decode(file.data);
    expect(text).toContain('Emma - Jane Austen.md');
    expect(text).toContain('Emma - Jane Austen (2).md');
    expect(libraryFile([emma], 'json', at).name).toBe('Yuga Reader annotations 2026-12-25.json');
  });
});
