/**
 * Every platform-specific capability sits behind this interface so the UI never
 * branches on platform. Adapters stay thin: they expose primitives (the Rust
 * core, a SQL database, file storage) and the library logic built on them
 * (src/library) is written once. Both implementations must pass the shared
 * contract tests (docs/DEVELOPMENT_PLAN.md §6.3).
 */
import type { Database } from '@yuga/db';

export type PlatformKind = 'web' | 'desktop' | 'mobile';

export interface PlatformInfo {
  kind: PlatformKind;
  /** e.g. "macos", "windows", "linux", "ios", "android", "web" */
  os: string;
  coreVersion: string;
}

/** Mirrors `yuga_core::Contributor`. */
export interface Contributor {
  name: string;
  sortName: string | null;
  /** MARC relator code, e.g. `aut`, `edt`, `trl`. */
  role: string | null;
}

/** What a book file is, from its bytes. */
export type BookFormat = 'epub' | 'pdf';

/** Mirrors `yuga_core::BookMetadata`. */
export interface BookMetadata {
  format: BookFormat;
  /** The OPF's version; null for a PDF. */
  epubVersion: string | null;
  identifier: string | null;
  title: string | null;
  authors: Contributor[];
  language: string | null;
  publisher: string | null;
  publishedAt: string | null;
  description: string | null;
  series: { name: string; index: number | null } | null;
  layout: 'reflowable' | 'fixed';
  /** Declared by an EPUB; a PDF's cover is rendered from its first page. */
  cover: { path: string; mediaType: string } | null;
  /** Chapters in the spine; a PDF's pages. */
  spineLen: number;
}

/** Mirrors `BookInspection` in src-tauri/src/core_cmds.rs. */
export interface BookInspection {
  /** SHA-256 of the file, lowercase hex. */
  contentHash: string;
  metadata: BookMetadata;
}

/** A book's cover for the library grid. */
export interface CoverImage {
  bytes: Uint8Array;
  /**
   * A JPEG thumbnail (`CoreApi.thumbnail`); otherwise the book's own image,
   * which the core could not decode (an SVG, say), of `metadata.cover`'s type.
   */
  thumbnail: boolean;
}

export interface SourceInspection extends BookInspection {
  /** Null if the book has none, or its cover can't be read. */
  cover: CoverImage | null;
}

/** yuga-core: native over IPC, or compiled to WASM on the web. */
export interface CoreApi {
  /** Rejects with the parser's message if the bytes are not a readable EPUB or PDF. */
  inspect(bytes: Uint8Array): Promise<BookInspection>;
  /** The cover image bytes, or null if the book has none. */
  extractCover(bytes: Uint8Array): Promise<Uint8Array | null>;
  /**
   * A JPEG of a cover image (JPEG, PNG, GIF or WebP) scaled to fit the library
   * grid. Rejects if the image cannot be decoded or is implausibly large.
   */
  thumbnail(image: Uint8Array): Promise<Uint8Array>;
}

/**
 * Cover thumbnails, cached by the app. Paths are `covers/<file>`, where the
 * file name is `[A-Za-z0-9._-]`, not starting with a dot. Implementations
 * reject anything else. Book files are never copied here: they stay in the
 * library folder (see `LibrarySource`).
 */
export interface BookStorage {
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Rejects if the file does not exist. */
  read(path: string): Promise<Uint8Array>;
  /** Succeeds if the file does not exist. */
  remove(path: string): Promise<void>;
  /** Drops any copy kept on the device, for a file removed from its folder some other way. */
  forget?(path: string): Promise<void>;
}

/**
 * Copies of covers kept on the device (the system's cache folder), so one
 * shown once isn't read from the library folder again: on a cloud drive that
 * is a download. Never the only copy; the system may empty it at any time.
 */
export interface CoverCache {
  /** Null if there is no copy. */
  read(path: string): Promise<Uint8Array | null>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Succeeds if there is no copy. */
  remove(path: string): Promise<void>;
}

/** The library folder, as the user sees it. */
export interface LibraryFolder {
  /** Display name only, e.g. "Books". Never a path the app can act on. */
  name: string;
}

/** A book file (EPUB or PDF) found in the library folder. */
export interface SourceFile {
  /**
   * Identifies the file to `LibrarySource.read`. Opaque: a relative path on
   * desktop, iOS and the web, a document id on Android.
   */
  ref: string;
  /** Relative to the folder, `/`-separated, for display and sorting. */
  path: string;
  size: number;
  modifiedMs: number;
}

/** A file the scan saw but could not use, with why. */
export interface SkippedFile {
  path: string;
  reason: string;
}

export interface FolderListing {
  files: SourceFile[];
  skipped: SkippedFile[];
  /**
   * Some folder couldn't be listed (a cloud drive offline, say): books not
   * listed may still be there, so the scan hides none.
   */
  incomplete?: boolean;
}

/**
 * How a book's read fails when its file isn't on the device and the cloud
 * drive didn't send it in time (offline, say). The native code rejects with
 * this message, so the scan stops waiting on the drive for the rest.
 */
export const NOT_DOWNLOADED =
  'Not downloaded yet: the cloud drive didn’t send it in time. Rescan when it’s online';

export function isNotDownloaded(error: unknown): boolean {
  return (error instanceof Error ? error.message : String(error)).startsWith('Not downloaded yet');
}

/**
 * Whether the app may read the library folder now:
 * - `granted`: yes.
 * - `prompt`: a folder was chosen, but access must be asked for again with
 *   `reconnect()` from a click (the web forgets it between visits).
 * - `none`: no folder is chosen.
 */
export type FolderAccess = 'granted' | 'prompt' | 'none';

/**
 * The one folder the library is read from, in place. The adapter owns the
 * choice: only `pick()` changes it, so nothing can point reads elsewhere.
 *
 * Every implementation lists recursively and:
 * - matches names ending in `.epub` or `.pdf` in any case;
 * - skips hidden files and folders (leading `.`);
 * - never follows symlinks;
 * - reports, instead of listing, files over `MAX_BOOK_BYTES` and folders
 *   named `*.epub` (Apple Books keeps books unzipped like that).
 */
export interface LibrarySource {
  /**
   * False where the platform cannot keep access between visits (Firefox and
   * Safari on the web): the folder must be chosen again each time.
   */
  readonly remembersAccess: boolean;
  /**
   * True where a file's ref is its path (desktop, iOS, the web): a book's ref
   * can then be worked out from its path alone, as for a library copied from
   * another device. Not on Android, whose refs are the provider's document ids.
   */
  readonly refsArePaths?: boolean;
  folder(): Promise<LibraryFolder | null>;
  /** Opens the OS folder picker. Null if the user cancels. */
  pick(): Promise<LibraryFolder | null>;
  access(): Promise<FolderAccess>;
  /** Asks again for access to the chosen folder. Call from a user gesture. */
  reconnect(): Promise<boolean>;
  /** `onProgress` gets the number of books found so far. */
  list(onProgress?: (found: number) => void): Promise<FolderListing>;
  /** Rejects if the file is gone or outside the folder. */
  read(ref: string): Promise<Uint8Array>;
  /**
   * Deletes a book's file from the folder for good, for a removed book the
   * user asked to delete: only an `.epub` or `.pdf` file the scan could list, never a
   * folder, a symlink or a sync file. Succeeds if the file is already gone;
   * rejects where the folder can't be changed. Missing where the platform
   * can't write the folder (Firefox and Safari on the web).
   */
  deleteBook?(ref: string): Promise<void>;
  /**
   * What a scan needs of a book, worked out where the file is (natively):
   * `read` and `CoreApi` give the same, but carry the whole book across to
   * the app, which costs seconds a book through Android's webview. Rejects
   * as `read` does, or with the parser's message.
   */
  inspect?(ref: string): Promise<SourceInspection>;
  /**
   * The scan was stopped: gives up the `inspect`s still waiting or under way
   * (a cloud drive downloading the books), which then reject. Other reads,
   * such as a book being opened, go on.
   */
  cancelInspections?(): Promise<void>;
  /**
   * Calls `onChange` whenever a book in the folder may have changed, and
   * `onSync` when the sync files may have (another device synced), for as
   * long as the app runs, following the folder when another is picked. A
   * later call replaces the listeners. Resolves to false where the platform
   * can't watch (iOS, Android, most browsers): the app syncs on returning to
   * the foreground instead. Books are only rescanned by hand.
   */
  watch(onChange: () => void, onSync?: () => void): Promise<boolean>;
  /**
   * The folder's `.yuga-sync` folder, where Yuga's devices swap their changes
   * through whatever syncs the library folder (ADR-0012), and keep their
   * libraries (ADR-0013). Read-only (`readOnly`) where the platform can't
   * write to the folder.
   */
  readonly syncFiles?: SyncFiles;
  /** Calibre libraries in the folder, where the platform can read them (desktop). */
  readonly calibre?: CalibreSource;
}

/**
 * Sync files: the only files the app writes in the library folder. Paths are
 * relative to `.yuga-sync`, plain names only: `<device>/<file>.json` (change
 * files, and the device's `library.json`), or `<device>/covers/<file>` with
 * an image extension (its cover thumbnails; see `syncPath`).
 */
export interface SyncFiles {
  /**
   * True where the files can be read but not written (Firefox and Safari read
   * the folder as picked files): the library opens, and changes last until
   * the app closes.
   */
  readonly readOnly?: boolean;
  /** Every sync file, covers left out (they are read by name); none before the first sync. */
  list(): Promise<{ path: string; size: number }[]>;
  read(path: string): Promise<string>;
  /** Writes the file whole: other devices never see part of it. */
  write(path: string, text: string): Promise<void>;
  readBytes(path: string): Promise<Uint8Array>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  /** One already gone is fine. */
  remove(path: string): Promise<void>;
  /** The names of a device's cover thumbnails (`<device>/covers/`); none if it has none. */
  listCovers(device: string): Promise<string[]>;
  /** Removes a device's whole folder, covers and all; one already gone is fine. */
  removeDevice(device: string): Promise<void>;
}

/** The folder in a device's sync folder that holds its cover thumbnails. */
export const COVERS_DIR = 'covers';
const COVER_EXTENSIONS = ['.jpg', '.png', '.gif', '.webp', '.svg', '.avif'];
/** A plain name: letters, digits, `-`, `_` and `.`, not starting with `.`. */
const plainName = (name: string) =>
  name.length > 0 && name.length <= 128 && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(name);

/**
 * A sync file's path as its parts, checked as every platform checks it
 * (`check_sync_path` in the library-folder plugin); throws for any other.
 */
export function syncPath(path: string): string[] {
  const parts = path.split('/');
  const last = parts.at(-1)!;
  const ok =
    parts.length <= 2
      ? last.endsWith('.json')
      : parts.length === 3 &&
        parts[1] === COVERS_DIR &&
        COVER_EXTENSIONS.some((ext) => last.endsWith(ext));
  if (!ok || !parts.every(plainName)) throw new Error(`Not a sync file: ${path}`);
  return parts;
}

/**
 * One EPUB or PDF in a Calibre library, with Calibre's details; null or empty where Calibre has
 * none. A book in both formats is two, the PDF's key ending in `:pdf`.
 */
export interface CalibreBook {
  /** Calibre's id for the book (its uuid), which survives Calibre moving the book's folder. */
  key: string;
  /** Relative to the library folder, as a scan records the book's path. */
  file: string;
  /** Calibre's `cover.jpg` for it, relative to the library folder. */
  cover: string | null;
  title: string | null;
  authors: string[];
  series: { name: string; index: number | null } | null;
  tags: string[];
  /** Plain text. */
  description: string | null;
  publisher: string | null;
  /** Calibre's first language code (ISO 639-2, e.g. "eng"). */
  language: string | null;
}

export interface CalibreSource {
  /** Folders holding a Calibre library (a `metadata.db`), relative; "" is the library folder itself. */
  libraries(): Promise<string[]>;
  /** Every EPUB and PDF in those libraries. Calibre's database is only read. */
  books(): Promise<CalibreBook[]>;
}

/** Larger files are skipped by the scan rather than read into memory. */
export const MAX_BOOK_BYTES = 512 * 1024 * 1024;

/** Reading aloud: speaks a sentence at a time. */
export interface SpeechEngine {
  /**
   * Speaks the text, stopping any being spoken. Resolves true once spoken,
   * false if stopped first; rejects if the engine fails.
   */
  speak(text: string, options: { lang: string | null; rate: number }): Promise<boolean>;
  stop(): void;
}

/**
 * This device's sync id, which names its folder in `.yuga-sync` (ADR-0012).
 * Kept by the platform, not in the library: the library lives in the folder.
 */
export interface DeviceIdStore {
  /** Null before one is kept. */
  get(): Promise<string | null>;
  set(id: string): Promise<void>;
}

export interface PlatformAdapter {
  info(): Promise<PlatformInfo>;
  core: CoreApi;
  /**
   * The library's database. Empty until `openDatabase`, and filled from the
   * library folder (ADR-0013, library/open.ts).
   */
  db: Database;
  /**
   * Opens `db` for this run of the app: empty, in memory, made afresh by each
   * call. While the database an older Yuga kept in the app is there, opens
   * that instead (`legacy`), for the app to move it into the folder.
   */
  openDatabase(): Promise<{ legacy: boolean }>;
  /** Deletes the old database and covers once moved; `db` is then empty, in memory. */
  dropLegacy(): Promise<void>;
  /** Reads a cover an older Yuga kept in the app (`covers/<file>`), to move it. */
  readLegacyCover(path: string): Promise<Uint8Array>;
  /** Cover thumbnails, in this device's folder in `.yuga-sync` (folderStorage.ts). */
  storage: BookStorage;
  source: LibrarySource;
  /** Where this device keeps its sync id: with folder access, all the app keeps of its own. */
  device: DeviceIdStore;
  /**
   * Opens an http(s) or mailto URL outside the app: in the system browser or
   * mail client natively, in a new tab on the web.
   */
  openExternal(url: string): Promise<void>;
  /**
   * The system's back gesture or button, where there is one (Android): while
   * listened to, it calls `onBack` instead of closing the app; the returned
   * function stops listening. `exit` closes the app.
   */
  readonly backButton?: {
    listen(onBack: () => void): () => void;
    exit(): Promise<void>;
  };
  /**
   * Shows the system dictionary's entry for the text, or else opens an online
   * dictionary with it (see textServices.ts).
   */
  lookUp(text: string): Promise<void>;
  /** Shows the system's translation of the text, or else opens an online translator. */
  translate(text: string): Promise<void>;
  /** Null where nothing can read aloud. */
  speech: SpeechEngine | null;
  /**
   * Hands over a file the app made: a Save dialog on desktop, a download on
   * the web, the share sheet on iOS and Android. False if cancelled.
   */
  exportFile(file: { name: string; mime: string; data: Uint8Array }): Promise<boolean>;
}

const STORAGE_PATH = /^covers\/(?!\.)[A-Za-z0-9._-]+$/;

export function isValidStoragePath(path: string): boolean {
  return STORAGE_PATH.test(path);
}
