/**
 * One round of sync: send this device's changes, then fetch and merge
 * everyone else's. Safe to run at any time and as often as wanted; a round
 * cut short (offline, closed) is finished by the next one.
 */
import type { SyncTransport } from './protocol.ts';
import { SYNC_PAGE, type SyncStore } from './store.ts';

export interface SyncResult {
  sent: number;
  received: number;
}

const running = new WeakMap<SyncStore, Promise<SyncResult>>();

/** Runs a round; a call while one runs joins it. */
export function syncOnce(store: SyncStore, transport: SyncTransport): Promise<SyncResult> {
  let round = running.get(store);
  if (!round) {
    round = runRound(store, transport).finally(() => running.delete(store));
    running.set(store, round);
  }
  return round;
}

async function runRound(store: SyncStore, transport: SyncTransport): Promise<SyncResult> {
  const result: SyncResult = { sent: 0, received: 0 };
  // Local changes are stamped before anything is merged, so a remote change
  // can't overwrite one that was never sent.
  await store.capture();

  let after = '';
  for (;;) {
    const ops = await store.pending(after, SYNC_PAGE);
    if (!ops.length) break;
    await transport.push(ops);
    await store.acknowledge(ops);
    result.sent += ops.length;
    after = ops.at(-1)!.hlc;
  }
  if (result.sent) await transport.compact?.(() => store.authored());

  let cursor = await store.cursor();
  for (;;) {
    const page = await transport.pull(cursor);
    result.received += await store.apply(page.ops);
    cursor = page.cursor;
    await store.setCursor(cursor);
    if (!page.more) break;
  }
  return result;
}
