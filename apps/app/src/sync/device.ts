import type { Database } from '@yuga/db';
import type { DeviceIdStore } from '../platform/types.ts';
import { newNode } from './hlc.ts';

const kept = new WeakMap<DeviceIdStore, Promise<string>>();

/**
 * This device's sync id, made on first use and kept by the platform. A device
 * that synced before has one in its old library database (`sync_meta.node`):
 * it keeps that one, and so its folder of files in `.yuga-sync`.
 */
export function deviceId(store: DeviceIdStore, db: Database): Promise<string> {
  let id = kept.get(store);
  if (!id) {
    id = keep(store, db);
    kept.set(store, id);
    id.catch(() => kept.delete(store));
  }
  return id;
}

async function keep(store: DeviceIdStore, db: Database): Promise<string> {
  const known = await store.get();
  if (known) return known;
  // An empty database, not yet migrated, has no tables at all.
  const [table] = await db.select(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sync_meta'",
  );
  const [old] = table
    ? await db.select<{ value: string }>("SELECT value FROM sync_meta WHERE key = 'node'")
    : [];
  const id = old?.value ?? newNode();
  await store.set(id);
  return id;
}
