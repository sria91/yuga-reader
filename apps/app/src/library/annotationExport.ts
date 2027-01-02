/**
 * Annotations as files to keep or share: Markdown to read, JSON for other
 * tools (or to bring back later). A passage's highlights (a colour, an
 * underline) go out as one, as the reader shows them.
 */
import { pageName, type HighlightStyle } from '@yuga/reader';
import type { BookFormat } from '../platform/types.ts';
import type { Annotation } from './annotations.ts';
import { byPassage } from './passages.ts';
import { zip } from './zip.ts';

export interface ExportBook {
  id: string;
  title: string;
  /** A PDF's passages say their page. */
  format?: BookFormat;
  /** A PDF's printed page numbers (`OpenedBook.pageLabels`), if known: else pages count from 1. */
  pageLabels?: string[];
  authors: string[];
  annotations: Annotation[];
}

export interface ExportFile {
  name: string;
  mime: string;
  data: Uint8Array;
}

const STYLE_NAMES: Record<HighlightStyle, string> = {
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  pink: 'Pink',
  underline: 'Underline',
};

/** A passage: its highlights' styles, its notes, when first made and last changed. */
interface Passage {
  kind: 'highlight' | 'bookmark';
  cfi: string;
  text: string;
  styles: HighlightStyle[];
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

function passagesOf(annotations: Annotation[]): Passage[] {
  return byPassage(annotations).map((group) => {
    const first = group[0]!;
    const notes = group.flatMap((a) => (a.note ? [a.note] : []));
    return {
      kind: first.kind,
      cfi: first.cfi,
      text: first.text,
      styles: group.flatMap((a) => (a.style ? [a.style] : [])),
      note: notes.length ? notes.join('\n\n') : null,
      createdAt: group.map((a) => a.createdAt).sort()[0]!,
      updatedAt: group
        .map((a) => a.updatedAt)
        .sort()
        .at(-1)!,
    };
  });
}

/** A PDF passage's page, from 1: page `i` is the CFI's step `/6/{2(i+1)}`. */
export function pageOf(cfi: string): number | null {
  const step = /^epubcfi\(\/6\/(\d+)/.exec(cfi)?.[1];
  return step ? Number(step) / 2 : null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Text that starts a line as a Markdown block (a heading, a list, a quote) can't: escaped. */
const literalLine = (line: string) => line.replace(/^(\s*)([#>+\-*]|\d+[.)])/, '$1\\$2');
const quote = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => `> ${literalLine(line)}`.trimEnd())
    .join('\n');

/** One book's annotations as Markdown. */
export function bookMarkdown(book: ExportBook, exportedAt = new Date()): string {
  const passages = passagesOf(book.annotations);
  const highlights = passages.filter((p) => p.kind === 'highlight');
  const bookmarks = passages.filter((p) => p.kind === 'bookmark');
  const notes = highlights.filter((p) => p.note).length;
  const page = (p: Passage) => {
    const n = book.format === 'pdf' ? pageOf(p.cfi) : null;
    return n ? `p. ${pageName(n, book.pageLabels)}` : null;
  };
  const lines = [`# ${literalLine(book.title)}`, ''];
  if (book.authors.length) lines.push(book.authors.join(', '), '');
  lines.push(
    `*${[
      plural(highlights.length, 'highlight'),
      plural(notes, 'note'),
      plural(bookmarks.length, 'bookmark'),
    ].join(', ')}. Exported from Yuga Reader on ${day(exportedAt)}.*`,
  );
  for (const p of highlights) {
    lines.push('', '---', '', quote(p.text), '');
    lines.push(
      `*${[...p.styles.map((s) => STYLE_NAMES[s]), ...(page(p) ? [page(p)] : [])].join(' · ')}*`,
    );
    if (p.note) lines.push('', p.note);
  }
  if (bookmarks.length) {
    lines.push('', '## Bookmarks', '');
    for (const p of bookmarks) {
      const at = page(p);
      lines.push(`- ${p.text ? `${p.text}…` : 'A bookmarked page'}${at ? ` (${at})` : ''}`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** Books' annotations as JSON: every field, to read back later. */
export function annotationsJson(books: ExportBook[], exportedAt = new Date()): string {
  return `${JSON.stringify(
    {
      format: 'yuga-reader-annotations',
      version: 1,
      exportedAt: exportedAt.toISOString(),
      books: books.map((b) => ({
        title: b.title,
        authors: b.authors,
        annotations: passagesOf(b.annotations).map((p) => ({
          kind: p.kind,
          text: p.text,
          cfi: p.cfi,
          ...(b.format === 'pdf' &&
            pageOf(p.cfi) && {
              page: pageOf(p.cfi),
              ...(b.pageLabels && { pageLabel: pageName(pageOf(p.cfi)!, b.pageLabels) }),
            }),
          ...(p.kind === 'highlight' && { styles: p.styles, note: p.note }),
          createdAt: p.createdAt,
          updatedAt: p.updatedAt,
        })),
      })),
    },
    null,
    2,
  )}\n`;
}

/** A name for a file about the book: "Emma - Jane Austen". */
export function fileStem(book: Pick<ExportBook, 'title' | 'authors'>): string {
  const stem = [book.title, book.authors[0]]
    .filter(Boolean)
    .join(' - ')
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  return stem.slice(0, 100).trim() || 'Annotations';
}

const encoder = new TextEncoder();

export function bookFile(book: ExportBook, format: 'markdown' | 'json', exportedAt = new Date()) {
  return format === 'markdown'
    ? {
        name: `${fileStem(book)}.md`,
        mime: 'text/markdown',
        data: encoder.encode(bookMarkdown(book, exportedAt)),
      }
    : {
        name: `${fileStem(book)}.json`,
        mime: 'application/json',
        data: encoder.encode(annotationsJson([book], exportedAt)),
      };
}

/** Every book's annotations: a zip of a Markdown file each, or one JSON file. */
export function libraryFile(
  books: ExportBook[],
  format: 'markdown' | 'json',
  exportedAt = new Date(),
): ExportFile {
  const name = `Yuga Reader annotations ${day(exportedAt)}`;
  if (format === 'json') {
    return {
      name: `${name}.json`,
      mime: 'application/json',
      data: encoder.encode(annotationsJson(books, exportedAt)),
    };
  }
  const used = new Set<string>();
  const files = books.map((book) => {
    const stem = fileStem(book);
    let unique = stem;
    for (let n = 2; used.has(unique.toLowerCase()); n++) unique = `${stem} (${n})`;
    used.add(unique.toLowerCase());
    return { name: `${unique}.md`, data: encoder.encode(bookMarkdown(book, exportedAt)) };
  });
  return { name: `${name}.zip`, mime: 'application/zip', data: zip(files, exportedAt) };
}
