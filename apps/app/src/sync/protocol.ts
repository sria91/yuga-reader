/**
 * What devices and the sync server exchange (ADR-0012): field changes, each
 * stamped with a hybrid logical clock time.
 */

/** A JSON value, as a field holds it. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * What a change is to. Keys are the same on every device: a book (and its
 * reading state) by content hash, the rest by their ids.
 *
 * - `book` (hash): title, description, publisher, authors, series, tags, archived, removed
 * - `reading` (hash): position, status, opened, furthest
 * - `annotation` (id): book, type, range, text, note, colour, created, deleted
 * - `collection` (id): name, rule, created, deleted
 * - `member` (`<collection id> <hash>`): in
 * - `setting` (`<scope> <key>`): value
 * - `session` (id): session
 */
export type Entity =
  'book' | 'reading' | 'annotation' | 'collection' | 'member' | 'setting' | 'session';

/** One field's new value. The latest `hlc` wins, except where a field merges otherwise. */
export interface SyncOp {
  entity: Entity;
  key: string;
  field: string;
  /** When it changed, as `formatHlc` writes it: these sort as the times do. */
  hlc: string;
  value: Json;
}

/** The server, as the engine sees it. */
export interface SyncTransport {
  /** Adds ops to the account's log. Pushing an op twice is harmless. */
  push(ops: SyncOp[]): Promise<void>;
  /**
   * Ops in the account's log after `cursor` (from the start for null), in log
   * order, with the cursor to ask from next; `more` if there are more to fetch.
   */
  pull(cursor: string | null): Promise<{ ops: SyncOp[]; cursor: string; more: boolean }>;
  /**
   * Tidies up after a push, where the transport keeps files (the library
   * folder): `authored` gives every value this device set that still stands.
   */
  compact?(authored: () => Promise<SyncOp[]>): Promise<void>;
}
