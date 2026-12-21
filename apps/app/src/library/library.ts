/**
 * Library operations, written once against the PlatformAdapter primitives so
 * native and web behave identically.
 */
import type { Statement } from '@yuga/db';
import type { BookMetadata, PlatformAdapter } from '../platform/types.ts';
import { uuidv7 } from './ids.ts';

/** A file to import: a browser `File`, or anything with the same shape. */
export interface ImportFile {
  name: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type ImportResult =
  | { status: 'imported'; fileName: string; bookId: string; title: string }
  | { status: 'duplicate'; fileName: string; bookId: string; title: string }
  | { status: 'failed'; fileName: string; error: string };

export interface BookSummary {
  id: string;
  title: string;
  /** Primary authors (`aut`), in book order, joined with ", ". */
  authors: string | null;
  coverPath: string | null;
  progressPct: number;
  addedAt: string;
}

const COVER_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};

export interface Library {
  importBooks(files: readonly ImportFile[]): Promise<ImportResult[]>;
  listBooks(): Promise<BookSummary[]>;
  readBookBytes(bookId: string): Promise<Uint8Array>;
  /** The cover as a Blob of the right type, or null. */
  readCover(coverPath: string): Promise<Blob | null>;
}

export function createLibrary(platform: PlatformAdapter): Library {
  const { core, db, storage } = platform;

  async function importOne(file: ImportFile): Promise<ImportResult> {
    const fileName = file.name;
    let bytes: Uint8Array;
    let inspection;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
      inspection = await core.inspect(bytes);
    } catch (e) {
      return { status: 'failed', fileName, error: message(e) };
    }
    const { contentHash, metadata } = inspection;
    const title = metadata.title ?? titleFromFileName(fileName);

    const [existing] = await db.select<{ id: string; title: string }>(
      'SELECT id, title FROM books WHERE content_hash = ?',
      [contentHash],
    );
    if (existing)
      return { status: 'duplicate', fileName, bookId: existing.id, title: existing.title };

    const bookId = uuidv7();
    const filePath = `books/${bookId}.epub`;
    const written: string[] = [];
    try {
      await storage.write(filePath, bytes);
      written.push(filePath);

      // A broken cover never blocks the import.
      let coverPath: string | null = null;
      const ext = metadata.cover && COVER_EXTENSIONS[metadata.cover.mediaType];
      if (ext) {
        const cover = await core.extractCover(bytes).catch(() => null);
        if (cover) {
          coverPath = `covers/${bookId}.${ext}`;
          await storage.write(coverPath, cover);
          written.push(coverPath);
        }
      }

      await db.batch(
        insertBook({
          bookId,
          title,
          filePath,
          coverPath,
          contentHash,
          metadata,
          fileSize: bytes.byteLength,
        }),
      );
      return { status: 'imported', fileName, bookId, title };
    } catch (e) {
      await Promise.all(written.map((p) => storage.remove(p).catch(() => undefined)));
      // Two imports of the same book racing: the loser finds the winner's row.
      const [winner] = await db
        .select<{ id: string; title: string }>(
          'SELECT id, title FROM books WHERE content_hash = ?',
          [contentHash],
        )
        .catch(() => []);
      if (winner) return { status: 'duplicate', fileName, bookId: winner.id, title: winner.title };
      return { status: 'failed', fileName, error: message(e) };
    }
  }

  return {
    async importBooks(files) {
      // One at a time: books can be large, and this bounds memory use.
      const results: ImportResult[] = [];
      for (const file of files) results.push(await importOne(file));
      return results;
    },

    listBooks: () =>
      db
        .select<{
          id: string;
          title: string;
          authors: string | null;
          cover_path: string | null;
          progress_pct: number | null;
          added_at: string;
        }>(
          `SELECT b.id, b.title, b.cover_path, b.added_at, rs.progress_pct,
           (SELECT group_concat(name, ', ') FROM (
              SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
              WHERE ba.book_id = b.id AND ba.role = 'aut' ORDER BY ba.position)) AS authors
         FROM books b LEFT JOIN reading_state rs ON rs.book_id = b.id
         WHERE b.deleted_at IS NULL
         ORDER BY b.added_at DESC, b.id DESC`,
        )
        .then((rows) =>
          rows.map((r) => ({
            id: r.id,
            title: r.title,
            authors: r.authors,
            coverPath: r.cover_path,
            progressPct: r.progress_pct ?? 0,
            addedAt: r.added_at,
          })),
        ),

    async readBookBytes(bookId) {
      const [row] = await db.select<{ file_path: string }>(
        'SELECT file_path FROM books WHERE id = ? AND deleted_at IS NULL',
        [bookId],
      );
      if (!row) throw new Error(`No book with id ${bookId}`);
      return storage.read(row.file_path);
    },

    async readCover(coverPath) {
      const ext = coverPath.split('.').pop() ?? '';
      const type = Object.entries(COVER_EXTENSIONS).find(([, e]) => e === ext)?.[0];
      if (!type) return null;
      const bytes = await storage.read(coverPath).catch(() => null);
      return bytes ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type }) : null;
    },
  };
}

function insertBook(b: {
  bookId: string;
  title: string;
  filePath: string;
  coverPath: string | null;
  contentHash: string;
  fileSize: number;
  metadata: BookMetadata;
}): Statement[] {
  const m = b.metadata;
  const statements: Statement[] = [
    {
      sql: `INSERT INTO books (id, content_hash, title, sort_title, language, publisher, published_at,
              description, cover_path, file_path, file_size, layout)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        b.bookId,
        b.contentHash,
        b.title,
        sortTitle(b.title, m.language),
        m.language,
        m.publisher,
        m.publishedAt,
        m.description,
        b.coverPath,
        b.filePath,
        b.fileSize,
        m.layout,
      ],
    },
    { sql: 'INSERT INTO reading_state (book_id) VALUES (?)', params: [b.bookId] },
  ];

  m.authors.forEach((a, position) => {
    statements.push(
      {
        sql: 'INSERT OR IGNORE INTO authors (id, name, sort_name) VALUES (?, ?, ?)',
        params: [uuidv7(), a.name, a.sortName ?? a.name],
      },
      {
        sql: `INSERT OR IGNORE INTO book_authors (book_id, author_id, role, position)
              SELECT ?, id, ?, ? FROM authors WHERE name = ?`,
        params: [b.bookId, a.role ?? 'aut', position, a.name],
      },
    );
  });

  if (m.series) {
    statements.push(
      {
        sql: 'INSERT OR IGNORE INTO series (id, name) VALUES (?, ?)',
        params: [uuidv7(), m.series.name],
      },
      {
        sql: 'INSERT INTO book_series (book_id, series_id, idx) SELECT ?, id, ? FROM series WHERE name = ?',
        params: [b.bookId, m.series.index, m.series.name],
      },
    );
  }

  statements.push({
    sql: 'INSERT INTO books_fts (book_id, title, authors, series, tags, description) VALUES (?, ?, ?, ?, ?, ?)',
    params: [
      b.bookId,
      b.title,
      m.authors.map((a) => a.name).join(' '),
      m.series?.name ?? '',
      '',
      m.description ?? '',
    ],
  });
  return statements;
}

/** "The Hobbit" sorts as "hobbit". Articles are stripped for English only. */
export function sortTitle(title: string, language: string | null): string {
  const t = title.trim().toLocaleLowerCase();
  if (language && !/^en\b/i.test(language)) return t;
  return t.replace(/^(the|a|an)\s+/, '');
}

export function titleFromFileName(name: string): string {
  return (
    name
      .replace(/\.epub$/i, '')
      .replace(/[_]+/g, ' ')
      .trim() || 'Untitled'
  );
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
