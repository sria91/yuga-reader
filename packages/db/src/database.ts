/**
 * The query API every platform provides: rusqlite behind Tauri commands on
 * native, wa-sqlite + OPFS in a worker on the web. Library code is written
 * once against this interface, so its SQL must stay in the SQLite subset both
 * engines share.
 *
 * Rules for SQL passed here:
 * - Use positional `?` placeholders only.
 * - A statement with parameters must be a single statement; parameterless
 *   statements may be multi-statement scripts (used by migrations).
 * - Values are strings, numbers or null. No blobs: book files live in
 *   storage, not in the database.
 */
export type SqlValue = string | number | null;

export interface Statement {
  sql: string;
  params?: SqlValue[];
}

export type Row = Record<string, SqlValue>;

export interface Database {
  select<T extends Row = Row>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Runs one statement; resolves to the number of rows it changed. */
  execute(sql: string, params?: SqlValue[]): Promise<number>;
  /** Runs the statements in one transaction: all of them apply, or none. */
  batch(statements: Statement[]): Promise<void>;
}
