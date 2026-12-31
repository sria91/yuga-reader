import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeLibraryPlatform } from '../test/fakePlatform.ts';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { BOOKS, FILES } from '../test/syncDevice.ts';
import { createLibrary } from './library.ts';
import { LibrarySaver, SAVE_AFTER_MS, SAVE_AFTER_SYNCED } from './saver.ts';

async function setUp() {
  const platform = await createFakeLibraryPlatform(BOOKS, FILES);
  const files = memoryCloudFolder().device();
  Object.assign(platform.source, { syncFiles: files });
  const library = createLibrary(platform);
  const saver = new LibrarySaver(platform, library);
  saver.enable();
  const saved = async () => files.copy.has(`${await library.sync.node()}/library.json`);
  return { platform, files, library, saver, saved };
}

describe('LibrarySaver', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => vi.useRealTimers());

  it('saves a while after a change sync doesn’t carry', async () => {
    const { library, saver, saved } = await setUp();
    await library.scan();
    expect(await saved()).toBe(false);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS);
    await saver.flush();
    expect(await saved()).toBe(true);
  });

  it('saves once many changes have synced, and not before', async () => {
    const { saver, saved } = await setUp();
    saver.noteSynced(SAVE_AFTER_SYNCED - 1);
    await vi.advanceTimersByTimeAsync(SAVE_AFTER_MS * 10);
    expect(await saved()).toBe(false);
    saver.noteSynced(1);
    await saver.flush();
    expect(await saved()).toBe(true);
  });

  it('saves nothing until enabled, and tries a failed save again', async () => {
    const { library, files, saver, saved } = await setUp();
    saver.enable(false);
    await library.scan();
    await saver.flush();
    expect(await saved()).toBe(false);

    saver.enable();
    const write = files.write;
    files.write = async () => {
      throw new Error('Offline');
    };
    await saver.flush();
    expect(saver.error).toBe('Offline');
    files.write = write;
    await saver.flush();
    expect(saver.error).toBeNull();
    expect(await saved()).toBe(true);
  });
});
