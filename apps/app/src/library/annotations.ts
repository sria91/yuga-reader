/**
 * Annotations: highlights (with an optional note) and bookmarks in a book.
 *
 * They belong to the book's row, which a scan keeps through moves, renames
 * and restores by content hash, so annotations survive all three. A deleted
 * annotation is marked, not erased, for sync to carry later (Phase 4).
 */
import type { Database } from '@yuga/db';
import {
  compareCfi,
  HIGHLIGHT_STYLES,
  normalizeText,
  type Cfi,
  type HighlightStyle,
} from '@yuga/reader';
import type { BookFormat } from '../platform/types.ts';
import type { ExportBook } from './annotationExport.ts';
import { uuidv7 } from './ids.ts';

export type AnnotationKind = 'highlight' | 'bookmark';

export interface Annotation {
  id: string;
  bookId: string;
  kind: AnnotationKind;
  /** A highlight's range, or a bookmarked page's start. */
  cfi: Cfi;
  /** A highlight's quoted text; how a bookmarked page begins. */
  text: string;
  /** Null for a bookmark. */
  style: HighlightStyle | null;
  /** A highlight's note, or null. */
  note: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Thrown for an annotation that cannot be saved as given. */
export class AnnotationError extends Error {
  override name = 'AnnotationError';
}

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

type AnnotationRow = {
  id: string;
  book_id: string;
  type: string;
  cfi_range: string;
  text: string | null;
  note: string | null;
  colour: string | null;
  created_at: string;
  updated_at: string;
};

const COLUMNS = 'id, book_id, type, cfi_range, text, note, colour, created_at, updated_at';

function fromRow(r: AnnotationRow): Annotation {
  const bookmark = r.type === 'bookmark';
  return {
    id: r.id,
    bookId: r.book_id,
    kind: bookmark ? 'bookmark' : 'highlight',
    cfi: r.cfi_range as Cfi,
    text: r.text ?? '',
    style: bookmark
      ? null
      : HIGHLIGHT_STYLES.includes(r.colour as HighlightStyle)
        ? (r.colour as HighlightStyle)
        : 'yellow',
    note: r.note,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

/** Book order; a CFI that doesn't parse goes last, by when it was made. */
function inBookOrder(a: Annotation, b: Annotation): number {
  try {
    return compareCfi(a.cfi, b.cfi) || a.createdAt.localeCompare(b.createdAt);
  } catch {
    return a.createdAt.localeCompare(b.createdAt);
  }
}

function validCfi(cfi: string): Cfi {
  if (!/^epubcfi\(.+\)$/.test(cfi)) throw new AnnotationError('Not a position in the book.');
  return cfi as Cfi;
}

function validStyle(style: string): HighlightStyle {
  if (!HIGHLIGHT_STYLES.includes(style as HighlightStyle)) {
    throw new AnnotationError(`Not a highlight style: ${style}.`);
  }
  return style as HighlightStyle;
}

/** Trimmed at its ends, keeping its line breaks; null if blank. */
const cleanNote = (note: string | null | undefined) => note?.trim() || null;

export function createAnnotations(db: Database) {
  async function get(id: string): Promise<Annotation | null> {
    const [row] = await db.select<AnnotationRow>(
      `SELECT ${COLUMNS} FROM annotations WHERE id = ? AND deleted_at IS NULL`,
      [id],
    );
    return row ? fromRow(row) : null;
  }

  async function insert(
    bookId: string,
    kind: AnnotationKind,
    values: { cfi: string; text: string; style: HighlightStyle | null; note: string | null },
  ): Promise<Annotation> {
    const [book] = await db.select('SELECT 1 FROM books WHERE id = ? AND deleted_at IS NULL', [
      bookId,
    ]);
    if (!book) throw new AnnotationError('This book is no longer in your library.');
    const id = uuidv7();
    await db.execute(
      `INSERT INTO annotations (id, book_id, type, cfi_range, text, note, colour)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [id, bookId, kind, validCfi(values.cfi), values.text, values.note, values.style],
    );
    return (await get(id))!;
  }

  return {
    get,

    /** The book's highlights and bookmarks, in book order. */
    async list(bookId: string): Promise<Annotation[]> {
      const rows = await db.select<AnnotationRow>(
        `SELECT ${COLUMNS} FROM annotations WHERE book_id = ? AND deleted_at IS NULL`,
        [bookId],
      );
      return rows.map(fromRow).sort(inBookOrder);
    },

    /**
     * The books that have annotations, each with its own in book order, by
     * title: to export. Books gone from the folder count; removed ones don't.
     */
    async exportable(bookId?: string): Promise<ExportBook[]> {
      const only = bookId === undefined ? '' : ' AND book_id = ?';
      const params = bookId === undefined ? [] : [bookId];
      const books = await db.select<{
        id: string;
        title: string;
        sort_title: string;
        format: BookFormat;
      }>(
        `SELECT b.id, b.title, b.sort_title, b.format FROM books b
         WHERE b.deleted_at IS NULL${only.replace('book_id', 'b.id')} AND EXISTS (
           SELECT 1 FROM annotations a WHERE a.book_id = b.id AND a.deleted_at IS NULL)`,
        params,
      );
      const authors = await db.select<{ book_id: string; name: string }>(
        `SELECT ba.book_id, a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
         WHERE ba.role = 'aut'${only.replace('book_id', 'ba.book_id')}
         ORDER BY ba.book_id, ba.position`,
        params,
      );
      const rows = await db.select<AnnotationRow>(
        `SELECT ${COLUMNS} FROM annotations WHERE deleted_at IS NULL${only}`,
        params,
      );
      const byBook = new Map<string, Annotation[]>();
      for (const a of rows.map(fromRow)) byBook.set(a.bookId, [...(byBook.get(a.bookId) ?? []), a]);
      return books
        .sort((x, y) => x.sort_title.localeCompare(y.sort_title))
        .map((b) => ({
          id: b.id,
          title: b.title,
          format: b.format,
          authors: authors.filter((a) => a.book_id === b.id).map((a) => a.name),
          annotations: (byBook.get(b.id) ?? []).sort(inBookOrder),
        }));
    },

    async addHighlight(
      bookId: string,
      highlight: { cfi: string; text: string; style: HighlightStyle; note?: string | null },
    ): Promise<Annotation> {
      const text = normalizeText(highlight.text);
      if (!text) throw new AnnotationError('Select some text to highlight.');
      return insert(bookId, 'highlight', {
        cfi: highlight.cfi,
        text,
        style: validStyle(highlight.style),
        note: cleanNote(highlight.note),
      });
    },

    /** `text`: how the page begins, its label in the list. */
    async addBookmark(
      bookId: string,
      bookmark: { cfi: string; text: string },
    ): Promise<Annotation> {
      return insert(bookId, 'bookmark', {
        cfi: bookmark.cfi,
        text: normalizeText(bookmark.text),
        style: null,
        note: null,
      });
    },

    /**
     * Changes a highlight's style or note, or moves an annotation (`cfi`, when
     * the reader found its text elsewhere). Returns it as saved.
     */
    async update(
      id: string,
      change: { style?: HighlightStyle; note?: string | null; cfi?: string },
    ): Promise<Annotation> {
      const current = await get(id);
      if (!current) throw new AnnotationError('This annotation is no longer in the book.');
      const isHighlight = current.kind === 'highlight';
      if (!isHighlight && (change.style !== undefined || change.note !== undefined)) {
        throw new AnnotationError('A bookmark has no style or note.');
      }
      await db.execute(
        `UPDATE annotations SET cfi_range = ?, colour = ?, note = ?, updated_at = ${NOW} WHERE id = ?`,
        [
          change.cfi === undefined ? current.cfi : validCfi(change.cfi),
          change.style === undefined ? current.style : validStyle(change.style),
          change.note === undefined ? current.note : cleanNote(change.note),
          id,
        ],
      );
      return (await get(id))!;
    },

    async remove(id: string): Promise<void> {
      await db.execute(
        `UPDATE annotations SET deleted_at = ${NOW}, updated_at = ${NOW}
         WHERE id = ? AND deleted_at IS NULL`,
        [id],
      );
    },
  };
}

export type Annotations = ReturnType<typeof createAnnotations>;
