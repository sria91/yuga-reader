import type { Statement } from '@yuga/db';

/**
 * The statements, with sync's change triggers off while they run (they must
 * run in one batch). For writes that aren't the reader's own changes: a scan
 * adding a book, sync writing what other devices changed.
 */
export function muted(statements: Statement[]): Statement[] {
  return [
    { sql: 'INSERT OR IGNORE INTO sync_mute VALUES (1)' },
    ...statements,
    { sql: 'DELETE FROM sync_mute' },
  ];
}
