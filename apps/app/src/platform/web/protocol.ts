import type { SqlValue, Statement } from '@yuga/db';

/** Messages between the web adapter and its worker (web/worker.ts). */
export type WorkerRequest =
  | { op: 'select'; sql: string; params: SqlValue[] }
  | { op: 'execute'; sql: string; params: SqlValue[] }
  | { op: 'batch'; statements: Statement[] }
  | { op: 'storageWrite'; path: string; bytes: Uint8Array }
  | { op: 'storageRead'; path: string }
  | { op: 'storageRemove'; path: string };

export type WorkerMessage = { id: number } & WorkerRequest;

export type WorkerReply =
  { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };
