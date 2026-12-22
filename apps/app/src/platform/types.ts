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

/** Mirrors `yuga_core::BookMetadata`. */
export interface BookMetadata {
  epubVersion: string;
  identifier: string | null;
  title: string | null;
  authors: Contributor[];
  language: string | null;
  publisher: string | null;
  publishedAt: string | null;
  description: string | null;
  series: { name: string; index: number | null } | null;
  layout: 'reflowable' | 'fixed';
  cover: { path: string; mediaType: string } | null;
  spineLen: number;
}

/** Mirrors `BookInspection` in src-tauri/src/core_cmds.rs. */
export interface BookInspection {
  /** SHA-256 of the file, lowercase hex. */
  contentHash: string;
  metadata: BookMetadata;
}

/** yuga-core: native over IPC, or compiled to WASM on the web. */
export interface CoreApi {
  /** Rejects with the parser's message if the bytes are not a readable EPUB. */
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
 * Book files and covers. Paths are `<area>/<file>`, where area is `books` or
 * `covers` and the file name is `[A-Za-z0-9._-]`, not starting with a dot.
 * Implementations reject anything else.
 */
export interface BookStorage {
  write(path: string, bytes: Uint8Array): Promise<void>;
  /** Rejects if the file does not exist. */
  read(path: string): Promise<Uint8Array>;
  /** Succeeds if the file does not exist. */
  remove(path: string): Promise<void>;
}

/**
 * Books the OS handed to the app (share sheet, "Open with", Finder or Files)
 * wait here until imported. Names sort oldest first. Empty on the web.
 */
export interface Inbox {
  list(): Promise<string[]>;
  read(name: string): Promise<Uint8Array>;
  /** Succeeds if the entry is already gone. */
  remove(name: string): Promise<void>;
  /** Calls `onArrival` when books may have arrived. Returns an unsubscribe function. */
  subscribe(onArrival: () => void): () => void;
}

export interface PlatformAdapter {
  info(): Promise<PlatformInfo>;
  core: CoreApi;
  /** Migrated before the adapter is handed to the UI. */
  db: Database;
  storage: BookStorage;
  inbox: Inbox;
  /**
   * Opens an http(s) or mailto URL outside the app: in the system browser or
   * mail client natively, in a new tab on the web.
   */
  openExternal(url: string): Promise<void>;
}

const STORAGE_PATH = /^(books|covers)\/(?!\.)[A-Za-z0-9._-]+$/;

export function isValidStoragePath(path: string): boolean {
  return STORAGE_PATH.test(path);
}
