/**
 * Library operations, written once against the PlatformAdapter primitives so
 * native and web behave identically.
 */
import type { SqlValue, Statement } from '@yuga/db';
import { normalizeSettings, type ReaderSettings } from '@yuga/reader';
import type {
  BookFormat,
  BookInspection,
  BookMetadata,
  CalibreBook,
  CoverImage,
  PlatformAdapter,
  SkippedFile,
  SourceFile,
} from '../platform/types.ts';
import { isNotDownloaded } from '../platform/types.ts';
import { createAnnotations, type Annotations } from './annotations.ts';
import { createReadingStats, type ReadingStats } from './readingStats.ts';
import { collectionFilter, createCollections, type Collections } from './collections.ts';
import { uuidv7 } from './ids.ts';
import { muted } from '../sync/mute.ts';
import { deviceId } from '../sync/device.ts';
import { createSyncStore, type SyncStore } from '../sync/store.ts';

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/** What a scan of the library folder changed. */
export interface ScanSummary {
  /** Books new to the library. */
  added: number;
  /** Books that had gone missing and were found again, reading position intact. */
  restored: number;
  /** Books no longer in the folder: hidden, with their reading position kept. */
  removed: number;
  /** Books still where they were, or moved within the folder. */
  unchanged: number;
  /** Extra copies of a book already in the library, left out of it. */
  duplicates: DuplicateFile[];
  /** Files that could not be used, and why. */
  failed: SkippedFile[];
  /**
   * Set when the scan was stopped before reading every new or changed file.
   * What it found is kept, and no book is hidden as gone: rescan to finish.
   */
  stopped?: true;
}

export type ScanProgress =
  { phase: 'listing'; found: number } | { phase: 'reading'; done: number; total: number };

/** Thrown by `readBookBytes` when the book's file cannot be read now. */
export class BookUnavailableError extends Error {
  override name = 'BookUnavailableError';
}

export type BookSort = 'added' | 'title' | 'author' | 'recent';
/**
 * Which books the library shows: by reading status, books that look like
 * duplicates of one another, or the archived or removed ones (shown nowhere else).
 */
export type BookStatusFilter =
  'all' | 'unread' | 'reading' | 'finished' | 'duplicates' | 'archived' | 'removed';

/** How the library grid is sorted and filtered; kept between visits. */
export interface LibraryView {
  sort: BookSort;
  status: BookStatusFilter;
  /** The collection shown, or null for all books. */
  collection: string | null;
  /** Covers in a grid, or a list of book details. */
  layout: LibraryLayout;
  /** Only EPUBs, or only PDFs; null for both. */
  format: BookFormat | null;
}

export type LibraryLayout = 'grid' | 'list';

export const defaultLibraryView: LibraryView = {
  sort: 'added',
  status: 'all',
  collection: null,
  layout: 'grid',
  format: null,
};

export interface BookQuery extends Partial<Omit<LibraryView, 'layout'>> {
  /** Words to find in title, authors, series, tags or description; each may be a prefix. */
  search?: string;
}

export interface BookSummary {
  id: string;
  title: string;
  /** Primary authors (`aut`), in book order, joined with ", ". */
  authors: string | null;
  coverPath: string | null;
  format: BookFormat;
  progressPct: number;
  addedAt: string;
  /** The book's series and its place in it, if it is in one. */
  series: { name: string; index: number | null } | null;
  /** When the book was last opened, or null if never. */
  lastOpenedAt: string | null;
}

type GoneBook = {
  id: string;
  content_hash: string;
  cover_path: string | null;
};

/** The setting recording this device's last scan: a `LastScan`. */
export const LAST_SCAN = 'last-scan';

export interface LastScan {
  at: string;
  /** It saw every file in the folder: not stopped, every folder listed, every file downloaded. */
  complete: boolean;
}

/** A file the scan left out: another copy of a book in the library. */
export interface DuplicateFile {
  /** Relative to the folder, for display. */
  path: string;
  /** For `LibrarySource.deleteBook`. */
  ref: string;
  /** The book it is a copy of. */
  bookId: string;
  /**
   * The same bytes as the book's own file, so it can be deleted without
   * losing anything. Not so for a second file of one Calibre book.
   */
  exact: boolean;
}

export interface DeletedFiles {
  deleted: number;
  failed: { path: string; reason: string }[];
}

export interface DeletedBooks {
  deleted: number;
  failed: { title: string; reason: string }[];
}

/** What can be edited about a book. Edits live in the library, never in the file (ADR-0004). */
export interface BookEdit {
  title: string;
  /** Primary authors, in order. Other contributors (editors, translators) are kept as they are. */
  authors: string[];
  series: { name: string; index: number | null } | null;
  tags: string[];
}

export interface BookDetails extends BookEdit {
  id: string;
  coverPath: string | null;
  /** Where the book is, relative to the library folder. */
  filePath: string;
}

/** Thrown by `updateBook` and `replaceCover` for input that cannot be saved. */
export class BookEditError extends Error {
  override name = 'BookEditError';
}

/** The largest image accepted as a replacement cover. */
export const MAX_COVER_IMAGE_BYTES = 32 * 1024 * 1024;

const COVER_EXTENSIONS: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
};

/** What importing from Calibre did. */
export interface CalibreImportSummary {
  /** Books in Yuga's library that took Calibre's details. */
  updated: number;
  /** Of those, the ones that took Calibre's cover. */
  covers: number;
  /** EPUBs Calibre has that aren't in Yuga's library (not scanned yet, or unreadable). */
  notInLibrary: number;
  /** Calibre covers that couldn't be read or used, relative to the library folder. */
  failedCovers: string[];
  /** Set when the import was stopped partway; what it did is kept. */
  stopped?: true;
}

export type CalibreImportProgress = { phase: 'details' | 'covers'; done: number; total: number };

/** Thrown by `importCalibre` when there is nothing to import. */
export class CalibreImportError extends Error {
  override name = 'CalibreImportError';
}

/** Books whose details are written in one transaction while importing. */
const IMPORT_CHUNK = 200;

export interface ReadingState {
  cfi: string | null;
  progressPct: number;
  status: 'unread' | 'reading' | 'finished';
}

export interface Library {
  /**
   * Brings the library in line with the folder: adds new books, hides ones
   * that are gone and restores ones that came back. Only new or changed files
   * are read. A call while a scan runs joins it (and gets no progress, and
   * can't stop it). `signal` stops the scan, keeping what it has found.
   */
  scan(onProgress?: (progress: ScanProgress) => void, signal?: AbortSignal): Promise<ScanSummary>;
  /** Books in the folder, sorted and filtered; all of them, newest first, by default. */
  listBooks(query?: BookQuery): Promise<BookSummary[]>;
  getLibraryView(): Promise<LibraryView>;
  saveLibraryView(view: LibraryView): Promise<LibraryView>;
  getBook(bookId: string): Promise<{ id: string; title: string } | null>;
  getReadingState(bookId: string): Promise<ReadingState | null>;
  /** Global reader settings, always valid (see `normalizeSettings`). */
  getReaderSettings(): Promise<ReaderSettings>;
  saveReaderSettings(settings: ReaderSettings): Promise<ReaderSettings>;
  /** Records where the reader is. `fraction` is 0–1 over the whole book. */
  saveReadingPosition(bookId: string, position: { cfi: string; fraction: number }): Promise<void>;
  readBookBytes(bookId: string): Promise<Uint8Array>;
  /** The cover as a Blob of the right type, or null. */
  readCover(coverPath: string): Promise<Blob | null>;
  /** Everything the edit form shows, or null if the book is not in the library. */
  getBookDetails(bookId: string): Promise<BookDetails | null>;
  /** Saves an edit (trimmed, without blanks or repeats) and returns what was saved. */
  updateBook(bookId: string, edit: BookEdit): Promise<BookDetails>;
  /** Makes `image` (JPEG, PNG, GIF or WebP) the book's cover; returns the new cover path. */
  replaceCover(bookId: string, image: Uint8Array): Promise<string>;
  /** PDF books in the folder with no cover yet, whose first page can become one. */
  pdfsWithoutCover(): Promise<string[]>;
  /**
   * A PDF's cover, drawn from its first page: stored unless the book has one
   * by now. Not an edit: the book's changed time stays. False if not stored.
   */
  setDrawnCover(bookId: string, image: Uint8Array): Promise<boolean>;
  /** Every tag in use, for suggestions. */
  listTags(): Promise<string[]>;
  /**
   * Adds a tag to books (`add`) or takes it off them. Tags match case-insensitively;
   * returns how many books changed.
   */
  tagBooks(bookIds: string[], tag: string, add: boolean): Promise<number>;
  /**
   * Marks books finished, or unread. Unread forgets the reading position, so the
   * book opens at its start; finished keeps it.
   */
  markBooks(bookIds: string[], status: 'unread' | 'finished'): Promise<void>;
  /**
   * Archives books (they leave the library and its collections, keeping their
   * progress, for Show: Archived), or brings them back.
   */
  archiveBooks(bookIds: string[], archived: boolean): Promise<void>;
  /**
   * Removes books from the library (for Show: Removed), or restores them. The
   * files stay in the folder, untouched; a rescan doesn't add them back.
   */
  removeBooks(bookIds: string[], removed: boolean): Promise<void>;
  /**
   * Drops the books no longer in the folder (`missing_at`) from this
   * device's library: their details, reading state, annotations, reading
   * sessions and covers. What sync knows of them is kept, waiting as for a
   * book this device never had, so other devices keep it and the book comes
   * back whole if a scan finds it again. Resolves to how many were dropped.
   */
  forgetMissingBooks(): Promise<number>;
  /**
   * Deletes removed books from the disk: each one's file from the library
   * folder for good, then the book from the library as `forgetMissingBooks`
   * does. Books not removed are left alone. A book whose file can't be deleted
   * stays removed, listed in `failed`. Rejects where the platform can't
   * delete files in the folder (`canDeleteBooks`).
   */
  deleteRemovedBooks(bookIds: string[]): Promise<DeletedBooks>;
  /**
   * Deletes extra copies a scan found from the disk, for good: only exact
   * ones, each read again first to check it still has the same bytes as its
   * book, whose own file stays. Those that don't, or can't be deleted, are
   * listed in `failed`. Rejects where `canDeleteBooks` is false.
   */
  deleteDuplicateFiles(copies: DuplicateFile[]): Promise<DeletedFiles>;
  /** Whether `deleteRemovedBooks` and `deleteDuplicateFiles` can work here. */
  readonly canDeleteBooks: boolean;
  /**
   * Gives the books of the Calibre libraries in the folder Calibre's title,
   * authors, series, tags, description, publisher and cover, replacing Yuga's
   * (ADR-0006). Details Calibre leaves empty are kept. Books are matched by
   * their path in the folder; Calibre's library is only read. `signal` stops
   * the import, keeping what it has done.
   */
  importCalibre(
    onProgress?: (progress: CalibreImportProgress) => void,
    signal?: AbortSignal,
  ): Promise<CalibreImportSummary>;
  /** Manual and smart collections, and putting books in manual ones. */
  collections: Collections;
  /** Highlights, notes and bookmarks in books. */
  annotations: Annotations;
  /** Reading sessions, and the statistics worked out from them. */
  stats: ReadingStats;
  /** What sync knows of this library: changes to send, and merging other devices' (ADR-0012). */
  sync: SyncStore;
}

const localChangeListeners = new WeakMap<PlatformAdapter, Set<() => void>>();

/**
 * Calls `listener` after changes to the library that sync's change files
 * don't carry: what a scan or a Calibre import found, the library view, a
 * cover, a book found gone. They live only in the snapshot (ADR-0013), so it
 * is saved after them. Returns a function that stops listening.
 */
export function onLocalChange(platform: PlatformAdapter, listener: () => void): () => void {
  let listeners = localChangeListeners.get(platform);
  if (!listeners) localChangeListeners.set(platform, (listeners = new Set()));
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

const putSettingStatement = (key: string, value: unknown) => ({
  sql: `INSERT INTO settings (scope, key, value_json) VALUES ('global', ?, ?)
        ON CONFLICT (scope, key) DO UPDATE SET value_json = excluded.value_json`,
  params: [key, JSON.stringify(value)],
});

/** Tells `onLocalChange` listeners of a change made outside `Library`. */
export function localChanged(platform: PlatformAdapter): void {
  for (const listener of localChangeListeners.get(platform) ?? []) listener();
}

/** Keeps covers stored in the same millisecond apart. */
let coverCount = 0;

export function createLibrary(platform: PlatformAdapter): Library {
  const localChange = () => localChanged(platform);
  const { core, db, storage, source } = platform;
  const collections = createCollections(db);
  const annotations = createAnnotations(db);
  const stats = createReadingStats(db);
  const sync = createSyncStore(db, {
    bookDetails: (bookId, change, language) => [
      ...detailStatements(bookId, change, language),
      ...refreshSearchRow(bookId),
    ],
    afterBookDetails: FORGET_UNUSED_NAMES,
    device: () => deviceId(platform.device, db),
  });

  /**
   * Drops books from the library: their details, tags, reading state,
   * annotations, sessions and covers. What sync knows of them is kept, waiting
   * as for a book this device never had.
   */
  async function forgetBooks(gone: GoneBook[]) {
    if (!gone.length) return;
    const hashes = JSON.stringify(gone.map((b) => b.content_hash));
    const ids = JSON.stringify(gone.map((b) => b.id));
    const inHashes = '(SELECT value FROM json_each(?))';
    await db.batch(
      muted([
        {
          sql: `INSERT OR IGNORE INTO sync_waiting (entity, key)
                SELECT DISTINCT entity, key FROM sync_fields
                WHERE (entity IN ('book', 'reading') AND key IN ${inHashes})
                   OR (entity = 'member' AND substr(key, instr(key, ' ') + 1) IN ${inHashes})
                   OR (entity = 'annotation' AND field = 'book'
                       AND json_extract(value_json, '$') IN ${inHashes})
                   OR (entity = 'session' AND field = 'session'
                       AND json_extract(value_json, '$.book') IN ${inHashes})`,
          params: [hashes, hashes, hashes, hashes],
        },
        {
          sql: 'DELETE FROM books_fts WHERE book_id IN (SELECT value FROM json_each(?))',
          params: [ids],
        },
        // Their authors, series, tags, reading state, annotations, sessions and collection places go with them.
        { sql: 'DELETE FROM books WHERE id IN (SELECT value FROM json_each(?))', params: [ids] },
        ...FORGET_UNUSED_NAMES,
      ]),
    );
    for (const { cover_path } of gone)
      if (cover_path) await storage.remove(cover_path).catch(() => {});
    localChange();
  }

  /** A global setting's parsed value; undefined if unset or unreadable. */
  async function getSetting(key: string): Promise<unknown> {
    const [row] = await db.select<{ value_json: string }>(
      "SELECT value_json FROM settings WHERE scope = 'global' AND key = ?",
      [key],
    );
    try {
      return row ? JSON.parse(row.value_json) : undefined;
    } catch {
      return undefined;
    }
  }

  async function putSetting(key: string, value: unknown) {
    const { sql, params } = putSettingStatement(key, value);
    await db.execute(sql, params);
  }

  /**
   * Thumbnails `image` as the book's cover and removes the old one. Rejects
   * with `ImageError` if the image can't be decoded.
   */
  /**
   * Stores `image` as the book's cover. `drawn`: a PDF's first page, kept only
   * if the book has no cover by now, without changing when it was edited.
   * Returns the cover's path, or null if not stored.
   */
  async function storeCover(
    bookId: string,
    oldPath: string | null,
    image: Uint8Array,
    drawn = false,
  ): Promise<string | null> {
    const thumb = await core.thumbnail(image).catch(() => {
      throw new ImageError();
    });
    // A new name each time: the old one may be cached by the grid. Two in one
    // millisecond (a drawn cover and a chosen one) still get their own.
    const coverPath = `covers/${bookId}.${Date.now().toString(36)}${(coverCount++).toString(36)}.jpg`;
    await storage.write(coverPath, thumb);
    try {
      const changed = drawn
        ? await db.execute('UPDATE books SET cover_path = ? WHERE id = ? AND cover_path IS NULL', [
            coverPath,
            bookId,
          ])
        : await db.execute(`UPDATE books SET cover_path = ?, updated_at = ${NOW} WHERE id = ?`, [
            coverPath,
            bookId,
          ]);
      if (drawn && !changed) {
        await storage.remove(coverPath).catch(() => undefined);
        return null;
      }
    } catch (e) {
      await storage.remove(coverPath).catch(() => undefined);
      throw e;
    }
    if (oldPath) await storage.remove(oldPath).catch(() => undefined);
    return coverPath;
  }

  async function importCalibre(
    onProgress?: (progress: CalibreImportProgress) => void,
    signal?: AbortSignal,
  ): Promise<CalibreImportSummary> {
    const stopped = abortion(signal);
    const found = source.calibre ? await source.calibre.books() : [];
    if (!found.length)
      throw new CalibreImportError('There are no Calibre books in your library folder.');
    const rows = await db.select<{
      id: string;
      file_path: string;
      language: string | null;
      cover_path: string | null;
    }>('SELECT id, file_path, language, cover_path FROM books WHERE missing_at IS NULL');
    const byPath = new Map(rows.map((r) => [pathKey(r.file_path), r]));
    const matched = found.flatMap((book) => {
      const row = byPath.get(pathKey(book.file));
      return row ? [{ book, row }] : [];
    });

    let updated = 0;
    for (let i = 0; i < matched.length && !signal?.aborted; i += IMPORT_CHUNK) {
      const chunk = matched.slice(i, i + IMPORT_CHUNK);
      const ids = JSON.stringify(chunk.map((m) => m.row.id));
      await db.batch([
        ...chunk.flatMap(({ book, row }) =>
          detailStatements(row.id, calibreChange(book), row.language),
        ),
        ...refreshSearchRows('SELECT value FROM json_each(?)', [ids]),
      ]);
      updated += chunk.length;
      onProgress?.({ phase: 'details', done: updated, total: matched.length });
    }
    await db.batch(FORGET_UNUSED_NAMES);

    const withCovers = signal?.aborted ? [] : matched.filter((m) => m.book.cover);
    const failedCovers: string[] = [];
    let covers = 0;
    for (const [i, { book, row }] of withCovers.entries()) {
      try {
        // A slow read (a cover still downloading) mustn't hold up stopping.
        const image = await Promise.race([source.read(book.cover!), stopped]);
        if (image === STOPPED || signal?.aborted) break;
        if (image.byteLength > MAX_COVER_IMAGE_BYTES) throw new ImageError();
        await storeCover(row.id, row.cover_path, image);
        covers++;
      } catch {
        failedCovers.push(book.cover!);
      }
      onProgress?.({ phase: 'covers', done: i + 1, total: withCovers.length });
    }
    return {
      updated,
      covers,
      notInLibrary: found.length - matched.length,
      failedCovers,
      ...(signal?.aborted ? { stopped: true as const } : {}),
    };
  }

  /** The Calibre books in the folder, by `pathKey`; none if they can't be read. */
  async function calibreBooksByPath(failed: SkippedFile[]): Promise<Map<string, CalibreBook>> {
    if (!source.calibre) return new Map();
    try {
      return new Map((await source.calibre.books()).map((b) => [pathKey(b.file), b]));
    } catch (e) {
      // The books are read instead.
      failed.push({ path: 'metadata.db', reason: message(e) });
      return new Map();
    }
  }

  /**
   * Prepares a book new to the library from Calibre's details, without
   * reading it: only its `cover.jpg`. Null if stopped meanwhile.
   */
  async function prepareCalibreBook(
    file: SourceFile,
    book: CalibreBook,
    stopped: Promise<typeof STOPPED>,
  ): Promise<(PendingWrite & { bookId: string }) | null> {
    const bookId = uuidv7();
    const covers: string[] = [];
    let coverPath: string | null = null;
    if (book.cover) {
      // A slow read (a cover still downloading) mustn't hold up stopping.
      const image = await Promise.race([source.read(book.cover).catch(() => null), stopped]);
      if (image === STOPPED) return null;
      const thumb =
        image && image.byteLength <= MAX_COVER_IMAGE_BYTES
          ? await core.thumbnail(image).catch(() => null)
          : null;
      if (thumb) {
        coverPath = `covers/${bookId}.jpg`;
        await storage.write(coverPath, thumb);
        covers.push(coverPath);
      }
    }
    const change = calibreChange(book);
    const language = languageTag(book.language);
    return {
      bookId,
      path: file.path,
      covers,
      // What a scan finds isn't the reader's change: other devices find it too.
      statements: muted([
        releaseRef(file.ref, bookId),
        ...insertBook({
          bookId,
          title: change.title ?? titleFromFileName(file.path),
          file,
          coverPath,
          contentHash: calibreHash(book),
          metadata: {
            authors: (change.authors ?? []).map((name) => ({ name, sortName: null, role: 'aut' })),
            series: change.series ?? null,
            language,
            publisher: change.publisher ?? null,
            publishedAt: null,
            description: change.description ?? null,
            // Unknown until read, for an EPUB; a PDF is always pages.
            ...formatOfName(file.path),
          },
        }),
        ...(change.tags
          ? [
              ...detailStatements(bookId, { tags: change.tags }, language),
              ...refreshSearchRow(bookId),
            ]
          : []),
      ]),
    };
  }

  /**
   * Prepares a book new to the library: writes its cover and returns the
   * statements that insert it. Nothing is in the database until they run.
   */
  async function prepareBook(
    file: SourceFile,
    inspection: BookInspection,
    image: CoverImage | null,
  ): Promise<PendingWrite & { bookId: string }> {
    const { contentHash, metadata } = inspection;
    const bookId = uuidv7();
    const covers: string[] = [];
    let coverPath: string | null = null;
    // The grid shows a small JPEG. Covers the core cannot decode (e.g. SVG)
    // are kept as they are, if a browser can show them.
    const ext =
      image && (image.thumbnail ? 'jpg' : COVER_EXTENSIONS[metadata.cover?.mediaType ?? '']);
    if (image && ext) {
      coverPath = `covers/${bookId}.${ext}`;
      await storage.write(coverPath, image.bytes);
      covers.push(coverPath);
    }
    return {
      bookId,
      path: file.path,
      covers,
      statements: muted([
        releaseRef(file.ref, bookId),
        ...insertBook({
          bookId,
          title: metadata.title ?? titleFromFileName(file.path),
          file,
          coverPath,
          contentHash,
          metadata,
        }),
      ]),
    };
  }

  /**
   * What a scan needs of a book: by the platform, where the file is, if it
   * can; otherwise read here and handed to the core, which then makes the
   * cover only if `cover()` is called, for a book new to the library.
   */
  async function inspectFile(
    ref: string,
  ): Promise<{ inspection: BookInspection; cover: () => Promise<CoverImage | null> }> {
    if (source.inspect) {
      const { cover, ...inspection } = await source.inspect(ref);
      return { inspection, cover: async () => cover };
    }
    const bytes = await source.read(ref);
    const inspection = await core.inspect(bytes);
    return { inspection, cover: () => coverOf(bytes, inspection.metadata) };
  }

  /** A broken cover never keeps a book out of the library: null. */
  async function coverOf(bytes: Uint8Array, metadata: BookMetadata): Promise<CoverImage | null> {
    const image = metadata.cover && (await core.extractCover(bytes).catch(() => null));
    if (!image) return null;
    const thumb = await core.thumbnail(image).catch(() => null);
    return thumb ? { bytes: thumb, thumbnail: true } : { bytes: image, thumbnail: false };
  }

  async function runScan(
    onProgress?: (progress: ScanProgress) => void,
    signal?: AbortSignal,
  ): Promise<ScanSummary> {
    const stopped = abortion(signal);
    // Books still coming from a cloud drive for this scan aren't waited for
    // once it stops: the platform gives them up, so opening one isn't held up.
    void stopped.then(() => source.cancelInspections?.().catch(() => undefined));
    // Listing a cloud drive's folders can take minutes: stopping doesn't wait for it.
    const listingDone = source.list((found) => onProgress?.({ phase: 'listing', found }));
    listingDone.catch(() => undefined);
    const listing = await Promise.race([listingDone, stopped]);
    if (listing === STOPPED)
      return {
        added: 0,
        restored: 0,
        removed: 0,
        unchanged: 0,
        duplicates: [],
        failed: [],
        stopped: true,
      };
    const files = [...listing.files].sort((x, y) => compareText(x.path, y.path));

    // Books removed from the library too: their files are still followed, so
    // a rescan never adds them back and restoring one finds its file.
    const rows = await db.select<BookRow>(
      `SELECT id, content_hash, file_ref, file_path, file_size, file_mtime, missing_at, deleted_at
       FROM books`,
    );
    const present = new Map(
      rows.filter((r) => !r.missing_at && r.file_ref).map((r) => [r.file_ref!, r]),
    );
    const byHash = new Map(rows.map((r) => [r.content_hash, r]));
    const claimed = new Set<string>();
    const summary: ScanSummary = {
      added: 0,
      restored: 0,
      removed: 0,
      unchanged: 0,
      duplicates: [],
      failed: [...listing.skipped],
    };

    // Books copied from another device's library (ADR-0013): found by path,
    // as their ref (Android) and modified time here aren't known yet.
    const copied = new Map(
      rows
        .filter((r) => !r.missing_at && (r.file_ref === null || r.file_mtime === null))
        .map((r) => [r.file_path, r]),
    );

    // Unchanged files are not read: a rescan of a large folder stays quick.
    const newOrChanged: SourceFile[] = [];
    const moved: Statement[] = [];
    for (const file of files) {
      let row = present.get(file.ref);
      const copy = copied.get(file.path);
      if (!row && copy && !copy.file_ref && !claimed.has(copy.id)) row = copy;
      if (
        row &&
        row.file_size === file.size &&
        (row.file_mtime === file.modifiedMs || row.file_mtime === null)
      ) {
        claimed.add(row.id);
        if (row.file_ref !== file.ref || row.file_mtime !== file.modifiedMs)
          moved.push(releaseRef(file.ref, row.id), {
            sql: 'UPDATE books SET file_ref = ?, file_path = ?, file_mtime = ? WHERE id = ?',
            params: [file.ref, file.path, file.modifiedMs, row.id],
          });
        else if (row.file_path !== file.path)
          moved.push({
            sql: 'UPDATE books SET file_path = ? WHERE id = ?',
            params: [file.path, row.id],
          });
      } else newOrChanged.push(file);
    }
    if (moved.length) await db.batch(moved);

    // Books a Calibre library in the folder lists are added from its
    // metadata.db, without being read (ADR-0006); the rest are read.
    // Calibre's metadata.db may come from a cloud drive: stopping doesn't wait for it either.
    const calibre = newOrChanged.length
      ? await Promise.race([
          calibreBooksByPath(summary.failed),
          stopped.then(() => new Map<string, CalibreBook>()),
        ])
      : new Map<string, CalibreBook>();
    if (signal?.aborted) summary.stopped = true;
    const fromCalibre = newOrChanged.filter((f) => calibre.has(pathKey(f.path)));
    const toRead = newOrChanged.filter((f) => !calibre.has(pathKey(f.path)));
    const total = newOrChanged.length;

    // Database writes are grouped: one transaction per book would cost more
    // than reading the book. A group that fails is retried book by book.
    let pending: (PendingWrite & { added?: string; claims: string; hash: string })[] = [];
    let flushedAt = Date.now();
    async function flush() {
      const group = pending;
      pending = [];
      flushedAt = Date.now();
      if (!group.length) return;
      try {
        await db.batch(group.flatMap((w) => w.statements));
        summary.added += group.filter((w) => w.added).length;
        return;
      } catch {
        // Find the books at fault, below.
      }
      for (const w of group) {
        try {
          await db.batch(w.statements);
          if (w.added) summary.added++;
        } catch (e) {
          claimed.delete(w.claims);
          if (w.added) byHash.delete(w.hash);
          await Promise.all(w.covers.map((c) => storage.remove(c).catch(() => undefined)));
          summary.failed.push({ path: w.path, reason: message(e) });
        }
      }
    }

    for (const [i, file] of fromCalibre.entries()) {
      onProgress?.({ phase: 'reading', done: i, total });
      if (signal?.aborted) {
        summary.stopped = true;
        break;
      }
      const book: CalibreBook = calibre.get(pathKey(file.path))!;
      const hash = calibreHash(book);
      // A changed file stays the book it was (Calibre rewrites files it
      // embeds details in); a moved one is found by Calibre's id.
      const atRef = present.get(file.ref);
      const known = atRef && !claimed.has(atRef.id) ? atRef : byHash.get(hash);
      try {
        if (known && claimed.has(known.id)) {
          summary.duplicates.push({
            path: file.path,
            ref: file.ref,
            bookId: known.id,
            exact: false,
          });
        } else if (known) {
          claimed.add(known.id);
          pending.push({
            path: file.path,
            covers: [],
            claims: known.id,
            hash,
            statements: reattach(file, known.id),
          });
        } else {
          const write = await prepareCalibreBook(file, book, stopped);
          if (!write) {
            summary.stopped = true;
            break;
          }
          byHash.set(hash, { ...newRow, id: write.bookId, content_hash: hash });
          claimed.add(write.bookId);
          pending.push({ ...write, added: write.bookId, claims: write.bookId, hash });
        }
      } catch (e) {
        summary.failed.push({ path: file.path, reason: message(e) });
      }
      if (pending.length >= FLUSH_BOOKS || Date.now() - flushedAt >= FLUSH_MS) await flush();
    }

    // Read ahead: a few at once where the platform inspects books where they
    // are (a cloud drive sends files faster several at a time), and one book
    // in memory at a time, plus the next, where the bytes come here.
    const ahead = source.inspect ? READ_AHEAD : 1;
    // Once one file couldn't come down from the cloud drive, the rest
    // wouldn't either: they aren't waited for.
    let notDownloaded: unknown = null;
    const reads: Promise<{ book: Awaited<ReturnType<typeof inspectFile>> } | { error: unknown }>[] =
      [];
    const readAt = (i: number) => {
      if (i >= toRead.length || reads[i]) return;
      reads[i] = notDownloaded
        ? Promise.resolve({ error: notDownloaded })
        : inspectFile(toRead[i]!.ref).then(
            (book) => ({ book }),
            (error: unknown) => {
              if (isNotDownloaded(error)) notDownloaded ??= error;
              return { error };
            },
          );
    };
    for (const [i, file] of (summary.stopped ? [] : toRead).entries()) {
      onProgress?.({ phase: 'reading', done: fromCalibre.length + i, total });
      for (let j = i; j < i + ahead; j++) readAt(j);
      // A slow read (a file still downloading) mustn't hold up stopping.
      const read = await Promise.race([reads[i]!, stopped]);
      if (read === STOPPED || signal?.aborted) {
        summary.stopped = true;
        break;
      }
      delete reads[i];
      try {
        if ('error' in read) {
          // A book whose file changed but can't be read now stays as it was,
          // rather than go missing: it is still in the folder.
          const atRef = present.get(file.ref);
          if (atRef) claimed.add(atRef.id);
          throw read.error;
        }
        const { inspection, cover } = read.book;
        const known = byHash.get(inspection.contentHash);
        if (known && claimed.has(known.id)) {
          summary.duplicates.push({
            path: file.path,
            ref: file.ref,
            bookId: known.id,
            exact: true,
          });
        } else if (known) {
          // Moved, renamed, touched, or back after going missing.
          claimed.add(known.id);
          pending.push({
            path: file.path,
            covers: [],
            claims: known.id,
            hash: inspection.contentHash,
            statements: reattach(file, known.id),
          });
        } else {
          const write = await prepareBook(file, inspection, await cover());
          byHash.set(inspection.contentHash, {
            ...newRow,
            id: write.bookId,
            content_hash: inspection.contentHash,
          });
          claimed.add(write.bookId);
          pending.push({
            ...write,
            added: write.bookId,
            claims: write.bookId,
            hash: inspection.contentHash,
          });
        }
      } catch (e) {
        summary.failed.push({ path: file.path, reason: message(e) });
      }
      if (pending.length >= FLUSH_BOOKS || Date.now() - flushedAt >= FLUSH_MS) await flush();
    }
    await flush();
    if (total && !summary.stopped) onProgress?.({ phase: 'reading', done: total, total });

    // A stopped scan hasn't looked for moved books among the files it didn't
    // read, so it can't tell which books are gone; nor can one that couldn't
    // list every folder, or get every new file from the cloud drive (one may
    // be a book that moved).
    const unsure = summary.stopped || !!listing.incomplete || notDownloaded !== null;
    const gone = unsure ? [] : rows.filter((r) => !r.missing_at && !claimed.has(r.id));
    // Whether this device's library now holds the whole folder: another
    // device may start from a copy of it instead of scanning (ADR-0013).
    // Written with the books found gone, so it never says complete without them.
    const lastScan: LastScan = { at: new Date().toISOString(), complete: !unsure };
    if (gone.length)
      await db.batch([
        ...gone.map((r) => ({
          sql: `UPDATE books SET missing_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ? AND missing_at IS NULL`,
          params: [r.id],
        })),
        putSettingStatement(LAST_SCAN, lastScan),
      ]);
    else await putSetting(LAST_SCAN, lastScan);
    // Removed books come and go unreported: they are not in the library.
    const listed = (r: BookRow) => !r.deleted_at;
    summary.removed = gone.filter(listed).length;
    summary.restored = rows.filter((r) => listed(r) && r.missing_at && claimed.has(r.id)).length;
    summary.unchanged = rows.filter((r) => listed(r) && !r.missing_at && claimed.has(r.id)).length;
    // Other devices' notes, progress and edits for the books just added.
    if (summary.added) await sync.placeWaiting();
    return summary;
  }

  return {
    stats,
    sync,

    scan(onProgress, signal) {
      // One scan per platform at a time, however many Library objects exist.
      let running = runningScans.get(platform);
      if (!running) {
        running = runScan(onProgress, signal).finally(() => {
          runningScans.delete(platform);
          localChange();
        });
        runningScans.set(platform, running);
      }
      return running;
    },

    async listBooks(query = {}) {
      const { sort, status, collection, format } = normalizeView(query);
      const where = [
        status === 'removed' ? 'b.deleted_at IS NOT NULL' : 'b.deleted_at IS NULL',
        'b.missing_at IS NULL',
      ];
      if (status !== 'removed')
        where.push(status === 'archived' ? 'b.archived_at IS NOT NULL' : 'b.archived_at IS NULL');
      const params: SqlValue[] = [];
      if (format) {
        where.push('b.format = ?');
        params.push(format);
      }
      if (collection) {
        const filter = await collectionFilter(db, collection);
        if (!filter) return [];
        where.push(filter.sql);
        params.push(...filter.params);
      }
      const match = ftsQuery(query.search ?? '');
      if (match) {
        where.push('b.id IN (SELECT book_id FROM books_fts WHERE books_fts MATCH ?)');
        params.push(match);
      }
      if (status === 'unread' || status === 'reading' || status === 'finished') {
        where.push("coalesce(rs.status, 'unread') = ?");
        params.push(status);
      }
      const rows = await db.select<{
        id: string;
        title: string;
        sort_title: string;
        authors: string | null;
        author_sort: string | null;
        cover_path: string | null;
        format: BookFormat;
        progress_pct: number | null;
        added_at: string;
        last_opened_at: string | null;
        series_name: string | null;
        series_idx: number | null;
      }>(
        `SELECT b.id, b.title, b.sort_title, b.cover_path, b.format, b.added_at, rs.progress_pct,
           rs.last_opened_at, s.name AS series_name, bs.idx AS series_idx,
           (SELECT group_concat(name, ', ') FROM (
              SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
              WHERE ba.book_id = b.id AND ba.role = 'aut' ORDER BY ba.position)) AS authors,
           (SELECT a.sort_name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
              WHERE ba.book_id = b.id AND ba.role = 'aut' ORDER BY ba.position LIMIT 1) AS author_sort
         FROM books b LEFT JOIN reading_state rs ON rs.book_id = b.id
           LEFT JOIN book_series bs ON bs.rowid =
             (SELECT rowid FROM book_series WHERE book_id = b.id LIMIT 1)
           LEFT JOIN series s ON s.id = bs.series_id
         WHERE ${where.join(' AND ')}
         ORDER BY ${ORDER_BY[sort]}`,
        params,
      );
      // SQLite compares bytes ("Émile" after "Zola"); text sorts use the locale's rules.
      if (sort === 'title') rows.sort((x, y) => compareText(x.sort_title, y.sort_title));
      if (sort === 'author') {
        rows.sort(
          (x, y) =>
            Number(x.author_sort === null) - Number(y.author_sort === null) ||
            compareText(x.author_sort ?? '', y.author_sort ?? '') ||
            compareText(x.sort_title, y.sort_title),
        );
      }
      const shown = status === 'duplicates' ? likelyDuplicates(rows) : rows;
      return shown.map((r) => ({
        id: r.id,
        title: r.title,
        authors: r.authors,
        coverPath: r.cover_path,
        format: r.format,
        progressPct: r.progress_pct ?? 0,
        addedAt: r.added_at,
        series: r.series_name === null ? null : { name: r.series_name, index: r.series_idx },
        lastOpenedAt: r.last_opened_at,
      }));
    },

    async getLibraryView() {
      const view = normalizeView(await getSetting('library-view'));
      // The collection may have been deleted since.
      if (view.collection && !(await collections.get(view.collection))) view.collection = null;
      return view;
    },

    async saveLibraryView(view) {
      const valid = normalizeView(view);
      await putSetting('library-view', valid);
      localChange();
      return valid;
    },

    async getBook(bookId) {
      const [row] = await db.select<{ id: string; title: string }>(
        'SELECT id, title FROM books WHERE id = ? AND deleted_at IS NULL AND missing_at IS NULL',
        [bookId],
      );
      return row ?? null;
    },

    async getReaderSettings() {
      return normalizeSettings(await getSetting('reader'));
    },

    async saveReaderSettings(settings) {
      const valid = normalizeSettings(settings);
      await putSetting('reader', valid);
      return valid;
    },

    async getReadingState(bookId) {
      const [row] = await db.select<{
        cfi: string | null;
        progress_pct: number;
        status: ReadingState['status'];
      }>('SELECT cfi, progress_pct, status FROM reading_state WHERE book_id = ?', [bookId]);
      return row ? { cfi: row.cfi, progressPct: row.progress_pct, status: row.status } : null;
    },

    async saveReadingPosition(bookId, { cfi, fraction }) {
      const pct = Math.round(Math.min(Math.max(fraction, 0), 1) * 10000) / 100;
      // A book counts as finished once the reader reaches its last 0.5%.
      const status = pct >= 99.5 ? 'finished' : 'reading';
      await db.execute(
        `INSERT INTO reading_state
           (book_id, cfi, progress_pct, status, finished_at, furthest_cfi, furthest_pct,
            last_opened_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ${NOW}, ${NOW})
         ON CONFLICT (book_id) DO UPDATE SET
           furthest_cfi = CASE WHEN excluded.progress_pct > reading_state.furthest_pct
             THEN excluded.cfi ELSE reading_state.furthest_cfi END,
           furthest_pct = max(reading_state.furthest_pct, excluded.progress_pct),
           cfi = excluded.cfi,
           progress_pct = excluded.progress_pct,
           status = CASE WHEN reading_state.status = 'finished' THEN 'finished' ELSE excluded.status END,
           finished_at = coalesce(reading_state.finished_at, excluded.finished_at),
           last_opened_at = excluded.last_opened_at,
           updated_at = excluded.updated_at`,
        [
          bookId,
          cfi,
          pct,
          status,
          status === 'finished' ? new Date().toISOString() : null,
          cfi,
          pct,
        ],
      );
    },

    async readBookBytes(bookId) {
      const [row] = await db.select<{ file_ref: string | null }>(
        'SELECT file_ref FROM books WHERE id = ? AND deleted_at IS NULL AND missing_at IS NULL',
        [bookId],
      );
      if (!row) throw new BookUnavailableError('This book is no longer in your library.');
      // Copied from another device's library, and not yet found here.
      if (!row.file_ref)
        throw new BookUnavailableError('Rescan to find this book in the folder on this device.');
      try {
        return await source.read(row.file_ref);
      } catch (e) {
        if ((await source.access().catch(() => 'none')) !== 'granted') {
          throw new BookUnavailableError('Allow access to your library folder to open this book.');
        }
        // Gone since the last scan: hide it now rather than wait for the next one.
        await db.execute(
          `UPDATE books SET missing_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`,
          [bookId],
        );
        localChange();
        throw new BookUnavailableError(
          `This book is no longer in your library folder (${message(e)}).`,
        );
      }
    },

    async readCover(coverPath) {
      const ext = coverPath.split('.').pop() ?? '';
      const type = Object.entries(COVER_EXTENSIONS).find(([, e]) => e === ext)?.[0];
      if (!type) return null;
      const bytes = await storage.read(coverPath).catch(() => null);
      // Empty: lost in a crash before writes were synced. Show the placeholder.
      return bytes?.byteLength ? new Blob([bytes as Uint8Array<ArrayBuffer>], { type }) : null;
    },

    getBookDetails,

    async updateBook(bookId, edit) {
      const clean = normalizeEdit(edit);
      const [book] = await db.select<{ language: string | null }>(
        'SELECT language FROM books WHERE id = ? AND deleted_at IS NULL AND missing_at IS NULL',
        [bookId],
      );
      if (!book) throw new BookEditError('This book is no longer in your library.');

      await db.batch([
        ...detailStatements(bookId, clean, book.language),
        ...refreshSearchRow(bookId),
        ...FORGET_UNUSED_NAMES,
      ]);
      return (await getBookDetails(bookId))!;
    },

    async pdfsWithoutCover() {
      const rows = await db.select<{ id: string }>(
        `SELECT id FROM books
          WHERE format = 'pdf' AND cover_path IS NULL AND file_ref IS NOT NULL
            AND missing_at IS NULL AND deleted_at IS NULL
          ORDER BY added_at, id`,
      );
      return rows.map((r) => r.id);
    },
    async setDrawnCover(bookId, image) {
      if (image.byteLength > MAX_COVER_IMAGE_BYTES) return false;
      const stored = await storeCover(bookId, null, image, true);
      if (stored) localChange();
      return stored !== null;
    },
    async replaceCover(bookId, image) {
      if (image.byteLength > MAX_COVER_IMAGE_BYTES)
        throw new BookEditError('That image is too large (over 32 MB).');
      const [book] = await db.select<{ cover_path: string | null }>(
        'SELECT cover_path FROM books WHERE id = ? AND deleted_at IS NULL AND missing_at IS NULL',
        [bookId],
      );
      if (!book) throw new BookEditError('This book is no longer in your library.');
      const path = await storeCover(bookId, book.cover_path, image).catch((e: unknown) => {
        if (e instanceof ImageError)
          throw new BookEditError(
            'Yuga Reader can’t read that image. Choose a JPEG, PNG, GIF or WebP file.',
          );
        throw e;
      });
      localChange();
      // Not drawn: always stored.
      return path!;
    },

    importCalibre: (onProgress, signal) => importCalibre(onProgress, signal).finally(localChange),

    collections,
    annotations,

    async listTags() {
      const rows = await db.select<{ name: string }>('SELECT name FROM tags');
      return rows.map((r) => r.name).sort(compareText);
    },

    async tagBooks(bookIds, tag, add) {
      const name = tag.trim().replace(/\s+/g, ' ');
      if (!name) throw new BookEditError('Type a tag.');
      // Only books still in the library; one statement for any number of them.
      const ids = JSON.stringify([...new Set(bookIds)]);
      const books = `SELECT b.id FROM books b JOIN json_each(?) j ON j.value = b.id
                     WHERE b.deleted_at IS NULL AND b.missing_at IS NULL`;
      const tagId = 'SELECT id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1';
      const changed = await db.select<{ n: number }>(
        `SELECT count(*) AS n FROM (${books}) b WHERE ${add ? 'NOT' : ''} EXISTS
           (SELECT 1 FROM book_tags bt WHERE bt.book_id = b.id AND bt.tag_id = (${tagId}))`,
        [ids, name],
      );
      await db.batch([
        ...(add
          ? [
              {
                sql: `INSERT INTO tags (id, name) SELECT ?, ?
                      WHERE NOT EXISTS (SELECT 1 FROM tags WHERE name = ? COLLATE NOCASE)`,
                params: [uuidv7(), name, name],
              },
              {
                sql: `INSERT OR IGNORE INTO book_tags (book_id, tag_id)
                      SELECT id, (${tagId}) FROM (${books})`,
                params: [name, ids],
              },
            ]
          : [
              {
                sql: `DELETE FROM book_tags WHERE tag_id = (${tagId}) AND book_id IN (${books})`,
                params: [name, ids],
              },
              { sql: 'DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM book_tags)' },
            ]),
        ...refreshSearchRows(`SELECT value FROM json_each(?)`, [ids]),
      ]);
      return changed[0]?.n ?? 0;
    },

    async archiveBooks(bookIds, archived) {
      await db.execute(
        `UPDATE books SET archived_at = ${archived ? NOW : 'NULL'}, updated_at = ${NOW}
         WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
           AND (archived_at IS NULL) = ?`,
        [JSON.stringify(bookIds), archived ? 1 : 0],
      );
    },

    async forgetMissingBooks() {
      const gone = await db.select<GoneBook>(
        'SELECT id, content_hash, cover_path FROM books WHERE missing_at IS NOT NULL',
      );
      await forgetBooks(gone);
      return gone.length;
    },

    canDeleteBooks: Boolean(source.deleteBook),

    async deleteRemovedBooks(bookIds) {
      if (!source.deleteBook)
        throw new Error('This device can’t delete files in the library folder');
      const removed = await db.select<
        GoneBook & { title: string; file_ref: string; missing: number; shared: number }
      >(
        `SELECT b.id, b.title, b.content_hash, b.cover_path, b.file_ref,
           b.missing_at IS NOT NULL AS missing,
           -- Another book in the library at the same file: the file is kept for it.
           EXISTS (SELECT 1 FROM books o WHERE o.file_ref = b.file_ref AND o.id <> b.id
                   AND o.deleted_at IS NULL) AS shared
         FROM books b JOIN json_each(?) j ON j.value = b.id
         WHERE b.deleted_at IS NOT NULL`,
        [JSON.stringify([...new Set(bookIds)])],
      );
      const gone: GoneBook[] = [];
      const failed: DeletedBooks['failed'] = [];
      for (const book of removed) {
        try {
          // A missing book's file is already gone from where the library saw it.
          if (!book.missing && !book.shared) await source.deleteBook(book.file_ref);
          gone.push(book);
        } catch (e) {
          failed.push({ title: book.title, reason: e instanceof Error ? e.message : String(e) });
        }
      }
      await forgetBooks(gone);
      return { deleted: gone.length, failed };
    },

    async deleteDuplicateFiles(copies) {
      if (!source.deleteBook)
        throw new Error('This device can’t delete files in the library folder');
      let deleted = 0;
      const failed: DeletedFiles['failed'] = [];
      for (const copy of copies) {
        try {
          if (!copy.exact) throw new Error('Not the same file as the book in the library');
          const [book] = await db.select<{ content_hash: string; file_ref: string }>(
            'SELECT content_hash, file_ref FROM books WHERE id = ? AND missing_at IS NULL',
            [copy.bookId],
          );
          if (!book) throw new Error('The book isn’t in the folder');
          // The book's own file is never the one deleted.
          if (book.file_ref === copy.ref) throw new Error('It is the book’s own file');
          const { inspection } = await inspectFile(copy.ref);
          if (inspection.contentHash !== book.content_hash)
            throw new Error('It changed since the scan: rescan first');
          await source.deleteBook(copy.ref);
          deleted++;
        } catch (e) {
          failed.push({ path: copy.path, reason: e instanceof Error ? e.message : String(e) });
        }
      }
      return { deleted, failed };
    },

    async removeBooks(bookIds, removed) {
      // Restored books come back as they were, archived or not.
      await db.execute(
        `UPDATE books SET deleted_at = ${removed ? NOW : 'NULL'}, updated_at = ${NOW}
         WHERE id IN (SELECT value FROM json_each(?)) AND (deleted_at IS NULL) = ?`,
        [JSON.stringify(bookIds), removed ? 1 : 0],
      );
    },

    async markBooks(bookIds, status) {
      const ids = JSON.stringify([...new Set(bookIds)]);
      const books = `SELECT b.id FROM books b JOIN json_each(?) j ON j.value = b.id
                     WHERE b.deleted_at IS NULL AND b.missing_at IS NULL`;
      await db.execute(
        status === 'finished'
          ? `INSERT INTO reading_state (book_id, progress_pct, status, finished_at, updated_at)
             SELECT id, 100, 'finished', ${NOW}, ${NOW} FROM (${books}) WHERE true
             ON CONFLICT (book_id) DO UPDATE SET
               status = 'finished',
               finished_at = coalesce(reading_state.finished_at, excluded.finished_at),
               updated_at = excluded.updated_at`
          : `UPDATE reading_state SET cfi = NULL, progress_pct = 0, status = 'unread',
               finished_at = NULL, furthest_cfi = NULL, furthest_pct = 0, updated_at = ${NOW}
             WHERE book_id IN (${books})`,
        [ids],
      );
    },
  };

  async function getBookDetails(bookId: string): Promise<BookDetails | null> {
    const [book] = await db.select<{
      id: string;
      title: string;
      cover_path: string | null;
      file_path: string;
    }>(
      `SELECT id, title, cover_path, file_path FROM books
       WHERE id = ? AND deleted_at IS NULL AND missing_at IS NULL`,
      [bookId],
    );
    if (!book) return null;
    const [authors, series, tags] = await Promise.all([
      db.select<{ name: string }>(
        `SELECT a.name FROM book_authors ba JOIN authors a ON a.id = ba.author_id
         WHERE ba.book_id = ? AND ba.role = 'aut' ORDER BY ba.position`,
        [bookId],
      ),
      db.select<{ name: string; idx: number | null }>(
        `SELECT s.name, bs.idx FROM book_series bs JOIN series s ON s.id = bs.series_id
         WHERE bs.book_id = ? LIMIT 1`,
        [bookId],
      ),
      db.select<{ name: string }>(
        'SELECT t.name FROM book_tags bt JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = ?',
        [bookId],
      ),
    ]);
    return {
      id: book.id,
      title: book.title,
      authors: authors.map((a) => a.name),
      series: series[0] ? { name: series[0].name, index: series[0].idx } : null,
      tags: tags.map((t) => t.name).sort(compareText),
      coverPath: book.cover_path,
      filePath: book.file_path,
    };
  }
}

const STOPPED = Symbol('stopped');

/** How many books a scan reads at once, where the platform inspects them. */
const READ_AHEAD = 3;

/**
 * What stands for the content hash of a book added from Calibre without being
 * read: Calibre's id for it, which follows the book when Calibre moves it.
 */
function calibreHash(book: CalibreBook): string {
  return `calibre:${book.key}`;
}

/** The statements that point a known book at `file`: moved, renamed, or back after going missing. */
function reattach(file: SourceFile, bookId: string): Statement[] {
  return [
    releaseRef(file.ref, bookId),
    {
      sql: `UPDATE books SET file_ref = ?, file_path = ?, file_size = ?, file_mtime = ?,
              missing_at = NULL, updated_at = ${NOW} WHERE id = ?`,
      params: [file.ref, file.path, file.size, file.modifiedMs, bookId],
    },
  ];
}

/** Calibre's ISO 639-2 codes for the common languages, as the two-letter tags EPUBs use. */
const LANGUAGE_TAGS: Record<string, string> = {
  ara: 'ar',
  ben: 'bn',
  chi: 'zh',
  zho: 'zh',
  cze: 'cs',
  ces: 'cs',
  dan: 'da',
  dut: 'nl',
  nld: 'nl',
  eng: 'en',
  fin: 'fi',
  fre: 'fr',
  fra: 'fr',
  ger: 'de',
  deu: 'de',
  gre: 'el',
  ell: 'el',
  heb: 'he',
  hin: 'hi',
  hun: 'hu',
  ind: 'id',
  ita: 'it',
  jpn: 'ja',
  kan: 'kn',
  kor: 'ko',
  mal: 'ml',
  mar: 'mr',
  nor: 'no',
  per: 'fa',
  fas: 'fa',
  pol: 'pl',
  por: 'pt',
  rum: 'ro',
  ron: 'ro',
  rus: 'ru',
  san: 'sa',
  spa: 'es',
  swe: 'sv',
  tam: 'ta',
  tel: 'te',
  tha: 'th',
  tur: 'tr',
  ukr: 'uk',
  urd: 'ur',
  vie: 'vi',
};

function languageTag(code: string | null): string | null {
  if (!code) return null;
  return LANGUAGE_TAGS[code.toLowerCase()] ?? code;
}

/** Settles with `STOPPED` once `signal` aborts; never, without one. */
function abortion(signal: AbortSignal | undefined): Promise<typeof STOPPED> {
  return new Promise((resolve) => {
    if (signal?.aborted) resolve(STOPPED);
    else signal?.addEventListener('abort', () => resolve(STOPPED), { once: true });
  });
}

/** An image that can't be decoded. */
class ImageError extends Error {}

/** Paths as Calibre and the file system may spell them: in either Unicode form, in any case. */
function pathKey(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** Changes to a book's details; what is left out (or undefined) stays as it is. */
interface DetailChange {
  title?: string | undefined;
  authors?: string[] | undefined;
  /** null takes the book out of its series. */
  series?: { name: string; index: number | null } | null | undefined;
  tags?: string[] | undefined;
  description?: string | undefined;
  publisher?: string | undefined;
}

/** Calibre's details as a change: only what Calibre has, tidied like an edit. */
function calibreChange(book: CalibreBook): DetailChange {
  const tidy = (text: string | null) => text?.trim().replace(/\s+/g, ' ') || undefined;
  const authors = uniqueNames(book.authors);
  const tags = uniqueNames(book.tags);
  const series = tidy(book.series?.name ?? null);
  const index = book.series?.index;
  return {
    title: tidy(book.title),
    authors: authors.length ? authors : undefined,
    series: series
      ? {
          name: series,
          index: index != null && Number.isFinite(index) && index >= 0 ? index : null,
        }
      : undefined,
    tags: tags.length ? tags : undefined,
    description: book.description?.trim() || undefined,
    publisher: tidy(book.publisher),
  };
}

/** The statements that make the change. Run `FORGET_UNUSED_NAMES` and refresh the search row after. */
function detailStatements(
  bookId: string,
  change: DetailChange,
  language: string | null,
): Statement[] {
  const statements: Statement[] = [];
  const set: string[] = [];
  const params: SqlValue[] = [];
  if (change.title !== undefined) {
    set.push('title = ?', 'sort_title = ?');
    params.push(change.title, sortTitle(change.title, language));
  }
  if (change.description !== undefined) {
    set.push('description = ?');
    params.push(change.description);
  }
  if (change.publisher !== undefined) {
    set.push('publisher = ?');
    params.push(change.publisher);
  }
  if (set.length)
    statements.push({
      sql: `UPDATE books SET ${set.join(', ')}, updated_at = ${NOW} WHERE id = ?`,
      params: [...params, bookId],
    });
  if (change.authors)
    statements.push(
      { sql: "DELETE FROM book_authors WHERE book_id = ? AND role = 'aut'", params: [bookId] },
      ...change.authors.flatMap((name, position) => [
        {
          sql: 'INSERT OR IGNORE INTO authors (id, name, sort_name) VALUES (?, ?, ?)',
          params: [uuidv7(), name, authorSortName(name)],
        },
        {
          sql: `INSERT OR IGNORE INTO book_authors (book_id, author_id, role, position)
                SELECT ?, id, 'aut', ? FROM authors WHERE name = ?`,
          params: [bookId, position, name],
        },
      ]),
    );
  if (change.series !== undefined) {
    statements.push({ sql: 'DELETE FROM book_series WHERE book_id = ?', params: [bookId] });
    if (change.series)
      statements.push(
        {
          sql: 'INSERT OR IGNORE INTO series (id, name) VALUES (?, ?)',
          params: [uuidv7(), change.series.name],
        },
        {
          sql: 'INSERT INTO book_series (book_id, series_id, idx) SELECT ?, id, ? FROM series WHERE name = ?',
          params: [bookId, change.series.index, change.series.name],
        },
      );
  }
  if (change.tags)
    statements.push(
      { sql: 'DELETE FROM book_tags WHERE book_id = ?', params: [bookId] },
      // Tags match whatever case they were first written in: "sci-fi" is "Sci-Fi".
      ...change.tags.flatMap((name) => [
        {
          sql: `INSERT INTO tags (id, name) SELECT ?, ?
                WHERE NOT EXISTS (SELECT 1 FROM tags WHERE name = ? COLLATE NOCASE)`,
          params: [uuidv7(), name, name],
        },
        {
          sql: `INSERT OR IGNORE INTO book_tags (book_id, tag_id)
                SELECT ?, id FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1`,
          params: [bookId, name],
        },
      ]),
    );
  return statements;
}

/** Names no book uses any more would only clutter suggestions. */
const FORGET_UNUSED_NAMES: Statement[] = [
  { sql: 'DELETE FROM authors WHERE id NOT IN (SELECT author_id FROM book_authors)' },
  { sql: 'DELETE FROM series WHERE id NOT IN (SELECT series_id FROM book_series)' },
  { sql: 'DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM book_tags)' },
];

/** Rebuilds a book's search row from what the library now says about it. */
function refreshSearchRow(bookId: string): Statement[] {
  return refreshSearchRows('?', [bookId]);
}

/** Rebuilds the search rows of the books `ids` (SQL giving book ids) selects. */
export function refreshSearchRows(ids: string, params: SqlValue[]): Statement[] {
  return [
    { sql: `DELETE FROM books_fts WHERE book_id IN (${ids})`, params },
    {
      sql: `INSERT INTO books_fts (book_id, title, authors, series, tags, description)
            SELECT b.id, b.title,
              coalesce((SELECT group_concat(a.name, ' ') FROM book_authors ba
                        JOIN authors a ON a.id = ba.author_id WHERE ba.book_id = b.id), ''),
              coalesce((SELECT group_concat(s.name, ' ') FROM book_series bs
                        JOIN series s ON s.id = bs.series_id WHERE bs.book_id = b.id), ''),
              coalesce((SELECT group_concat(t.name, ' ') FROM book_tags bt
                        JOIN tags t ON t.id = bt.tag_id WHERE bt.book_id = b.id), ''),
              coalesce(b.description, '')
            FROM books b WHERE b.id IN (${ids})`,
      params,
    },
  ];
}

/** An edit with whitespace trimmed and blank or repeated entries dropped. */
export function normalizeEdit(edit: BookEdit): BookEdit {
  const title = edit.title.trim().replace(/\s+/g, ' ');
  if (!title) throw new BookEditError('A book needs a title.');
  const seriesName = edit.series?.name.trim().replace(/\s+/g, ' ');
  const index = edit.series?.index;
  if (index != null && !(Number.isFinite(index) && index >= 0))
    throw new BookEditError('A series number can’t be negative.');
  return {
    title,
    authors: uniqueNames(edit.authors),
    series: seriesName ? { name: seriesName, index: index ?? null } : null,
    tags: uniqueNames(edit.tags),
  };
}

/** Names trimmed, without blanks or repeats (ignoring case), in their first order. */
function uniqueNames(names: string[]): string[] {
  const seen = new Set<string>();
  return names
    .map((n) => n.trim().replace(/\s+/g, ' '))
    .filter((n) => n && !seen.has(n.toLocaleLowerCase()) && seen.add(n.toLocaleLowerCase()));
}

/**
 * How a name sorts when the book doesn't say: "J. R. R. Tolkien" as
 * "Tolkien, J. R. R.". Names already written that way, and single names, are
 * left alone.
 */
export function authorSortName(name: string): string {
  const parts = name.trim().split(/\s+/);
  if (name.includes(',') || parts.length < 2) return name.trim();
  return `${parts.at(-1)}, ${parts.slice(0, -1).join(' ')}`;
}

const ORDER_BY: Record<BookSort, string> = {
  added: 'b.added_at DESC, b.rowid DESC',
  // Title and author are re-sorted with the locale's collation; rowid keeps ties stable.
  title: 'b.rowid',
  author: 'b.rowid',
  // Most recently opened first; never-opened books after, newest first.
  recent: 'rs.last_opened_at IS NULL, rs.last_opened_at DESC, b.added_at DESC, b.rowid DESC',
};

const SORTS = Object.keys(ORDER_BY) as BookSort[];
const STATUSES: BookStatusFilter[] = [
  'all',
  'unread',
  'reading',
  'finished',
  'duplicates',
  'archived',
  'removed',
];

/** Any stored or passed value as a valid view; unknown fields fall back to the default. */
function normalizeView(value: unknown): LibraryView {
  const v = (value && typeof value === 'object' ? value : {}) as Partial<Record<string, unknown>>;
  return {
    sort: SORTS.includes(v.sort as BookSort) ? (v.sort as BookSort) : defaultLibraryView.sort,
    status: STATUSES.includes(v.status as BookStatusFilter)
      ? (v.status as BookStatusFilter)
      : defaultLibraryView.status,
    collection: typeof v.collection === 'string' && v.collection ? v.collection : null,
    layout: v.layout === 'list' ? 'list' : 'grid',
    format: v.format === 'epub' || v.format === 'pdf' ? v.format : null,
  };
}

/**
 * What two copies of a book share however they were made: the title without
 * case, accents, punctuation or a leading English article, and the same set of
 * authors.
 */
export function duplicateKey(title: string, authors: string | null): string {
  const plain = (text: string) =>
    text
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
  const names = (authors ?? '').split(', ').map(plain).filter(Boolean).sort().join(' & ');
  return `${plain(title).replace(/^(the|a|an) /, '')}\u0000${names}`;
}

/**
 * Books whose key another book of the same format shares, each group together, in the order
 * given. An EPUB and a PDF of one work are two books, not copies (ADR-0015).
 */
function likelyDuplicates<T extends { title: string; authors: string | null; format: BookFormat }>(
  rows: T[],
): T[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = `${row.format}\u0000${duplicateKey(row.title, row.authors)}`;
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return [...groups.values()].filter((g) => g.length > 1).flat();
}

/**
 * Typed words as an FTS5 query: every word must match, each as a prefix, so
 * results appear while typing. Words are quoted, so FTS5 syntax (AND, *, ")
 * is searched for as text. Empty if there is nothing to search for.
 */
export function ftsQuery(search: string): string {
  return search
    .split(/\s+/)
    .map((word) => word.replace(/"/g, ''))
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .map((word) => `"${word}"*`)
    .join(' ');
}

type BookRow = {
  id: string;
  content_hash: string;
  file_ref: string | null;
  file_path: string;
  file_size: number;
  file_mtime: number | null;
  missing_at: string | null;
  deleted_at: string | null;
};

/** Database writes for one book, waiting to be committed with others. */
interface PendingWrite {
  path: string;
  /** Cover files written for it: removed if its statements fail. */
  covers: string[];
  statements: Statement[];
}

/** A group of pending writes is committed at this many books, or after this long. */
const FLUSH_BOOKS = 50;
const FLUSH_MS = 1000;

const newRow = {
  file_ref: null,
  file_path: '',
  file_size: 0,
  file_mtime: null,
  missing_at: null,
  deleted_at: null,
};

const runningScans = new WeakMap<PlatformAdapter, Promise<ScanSummary>>();

/** Before a book takes `ref`, hides whichever other book held it (its file was replaced). */
function releaseRef(ref: string, bookId: string): Statement {
  return {
    sql: `UPDATE books SET missing_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
          WHERE file_ref = ? AND id <> ? AND missing_at IS NULL`,
    params: [ref, bookId],
  };
}

function insertBook(b: {
  bookId: string;
  title: string;
  file: SourceFile;
  coverPath: string | null;
  contentHash: string;
  metadata: Pick<
    BookMetadata,
    | 'authors'
    | 'series'
    | 'language'
    | 'publisher'
    | 'publishedAt'
    | 'description'
    | 'layout'
    | 'format'
  >;
}): Statement[] {
  const m = b.metadata;
  const statements: Statement[] = [
    {
      sql: `INSERT INTO books (id, content_hash, title, sort_title, language, publisher, published_at,
              description, cover_path, file_path, file_ref, file_size, file_mtime, layout, format)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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
        b.file.path,
        b.file.ref,
        b.file.size,
        b.file.modifiedMs,
        m.layout,
        m.format,
      ],
    },
    { sql: 'INSERT INTO reading_state (book_id) VALUES (?)', params: [b.bookId] },
  ];

  m.authors.forEach((a, position) => {
    statements.push(
      {
        sql: 'INSERT OR IGNORE INTO authors (id, name, sort_name) VALUES (?, ?, ?)',
        params: [uuidv7(), a.name, a.sortName ?? authorSortName(a.name)],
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

/** A title for a book without one, from its file name (`path` may include folders). */
export function titleFromFileName(path: string): string {
  return (
    (path.split('/').pop() ?? '')
      .replace(/\.(epub|pdf)$/i, '')
      .replace(/[_]+/g, ' ')
      .trim() || 'Untitled'
  );
}

/** A book not read yet (Calibre's): its format by its name, as the scan listed it. */
function formatOfName(path: string): Pick<BookMetadata, 'format' | 'layout'> {
  return /\.pdf$/i.test(path)
    ? { format: 'pdf', layout: 'fixed' }
    : { format: 'epub', layout: 'reflowable' };
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
function compareText(a: string, b: string): number {
  return collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);
}

function message(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
