import { describe, expect, it } from 'vitest';
import { memoryCloudFolder } from '../test/memoryCloudFolder.ts';
import { syncPath } from './types.ts';

describe('syncPath', () => {
  it('takes change files, a device’s library and its covers', () => {
    expect(syncPath('dev1/00000001-00000001.json')).toEqual(['dev1', '00000001-00000001.json']);
    expect(syncPath('dev1/library.json')).toEqual(['dev1', 'library.json']);
    expect(syncPath('dev1/covers/0190-ab.jpg')).toEqual(['dev1', 'covers', '0190-ab.jpg']);
    for (const ext of ['png', 'gif', 'webp', 'svg'])
      expect(() => syncPath(`d/covers/a.${ext}`)).not.toThrow();
  });

  it('refuses anything else, as every platform does', () => {
    for (const bad of [
      '../Emma.epub',
      'dev1/../../Emma.epub',
      'a/b/c.json',
      'dev1/.hidden.json',
      'dev1/notes.txt',
      'dev 1/x.json',
      '',
      'dev1/covers/abc.json',
      'dev1/covers/abc.exe',
      'dev1/thumbs/abc.jpg',
      'covers/abc.jpg',
      'dev1/covers/.abc.jpg',
      'dev1/covers/x/abc.jpg',
    ])
      expect(() => syncPath(bad), bad).toThrow('Not a sync file');
  });
});

describe('memoryCloudFolder', () => {
  it('keeps bytes, and lists covers no more than the platforms do', async () => {
    const cloud = memoryCloudFolder();
    const a = cloud.device();
    const b = cloud.device();
    const cover = new Uint8Array([0xff, 0xd8, 0, 0x80]);
    await a.writeBytes('dev1/covers/x.jpg', cover);
    await a.write('dev1/library.json', '{}');
    cloud.deliver();
    expect(await b.readBytes('dev1/covers/x.jpg')).toEqual(cover);
    expect(await b.list()).toEqual([{ path: 'dev1/library.json', size: 2 }]);
  });
});
