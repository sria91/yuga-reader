import { describe, expect, it } from 'vitest';
import { droppedFiles, refuseStrayFileDrops } from './useFileDrop.ts';

const file = (name: string) => new File(['x'], name);

function item(f: File, isDirectory = false): DataTransferItem {
  return {
    kind: 'file',
    type: '',
    getAsFile: () => f,
    getAsString: () => undefined,
    webkitGetAsEntry: () => ({ isDirectory }) as FileSystemEntry,
  } as DataTransferItem;
}

describe('droppedFiles', () => {
  it('keeps files and skips folders', () => {
    const book = file('a.epub');
    const data = { items: [item(book), item(file('Books'), true)], files: [] };
    expect(droppedFiles(data as unknown as DataTransfer)).toEqual([book]);
  });

  it('falls back to `files` when items are unavailable', () => {
    const book = file('a.epub');
    expect(droppedFiles({ items: [], files: [book] } as unknown as DataTransfer)).toEqual([book]);
  });
});

describe('refuseStrayFileDrops', () => {
  it('stops a dropped file from navigating the page', () => {
    const target = new EventTarget() as Window;
    refuseStrayFileDrops(target);
    const drop = new Event('drop', { cancelable: true });
    Object.defineProperty(drop, 'dataTransfer', { value: { types: ['Files'] } });
    target.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);

    const text = new Event('drop', { cancelable: true });
    Object.defineProperty(text, 'dataTransfer', { value: { types: ['text/plain'] } });
    target.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
  });
});
