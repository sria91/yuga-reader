import { migrate } from '@yuga/db';
import { createMemoryDatabase } from '@yuga/db/testing';
import { describe, expect, it } from 'vitest';
import { memoryDeviceId } from '../test/fakePlatform.ts';
import { deviceId } from './device.ts';

async function database() {
  const db = createMemoryDatabase();
  await migrate(db);
  return db;
}

describe('deviceId', () => {
  it('makes an id once and keeps it with the platform', async () => {
    const store = memoryDeviceId();
    const db = await database();
    const id = await deviceId(store, db);
    expect(id).toMatch(/^[0-9a-z]{16}$/);
    expect(await store.get()).toBe(id);
    expect(await deviceId(store, db)).toBe(id);
    // A new start (no cache): still the same.
    const again = { get: store.get, set: store.set };
    expect(await deviceId(again, db)).toBe(id);
  });

  it('keeps the id a device synced with before', async () => {
    const store = memoryDeviceId();
    const db = await database();
    await db.execute("INSERT INTO sync_meta (key, value) VALUES ('node', 'oldid42')");
    expect(await deviceId(store, db)).toBe('oldid42');
    expect(await store.get()).toBe('oldid42');
  });

  it('makes one for a database not yet migrated', async () => {
    const store = memoryDeviceId();
    expect(await deviceId(store, createMemoryDatabase())).toMatch(/^[0-9a-z]{16}$/);
  });

  it('tries again after the platform could not keep it', async () => {
    const store = memoryDeviceId();
    let fail = true;
    const flaky = {
      get: store.get,
      set: async (id: string) => {
        if (fail) throw new Error('disk full');
        await store.set(id);
      },
    };
    const db = await database();
    await expect(deviceId(flaky, db)).rejects.toThrow('disk full');
    fail = false;
    expect(await deviceId(flaky, db)).toBe(await store.get());
  });
});
