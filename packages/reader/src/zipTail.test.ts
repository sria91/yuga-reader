import { describe, expect, it } from 'vitest';
import { withoutTrailingBytes } from './zipTail.ts';

/** An empty ZIP archive (only its end record) after `before` bytes of entries. */
function archive(before = 0): Uint8Array {
  const bytes = new Uint8Array(before + 22);
  bytes.set([0x50, 0x4b, 0x05, 0x06], before);
  // Central directory: the `before` bytes just ahead of the record.
  new DataView(bytes.buffer).setUint32(before + 16, 0, true);
  new DataView(bytes.buffer).setUint32(before + 12, before, true);
  return bytes;
}

describe('withoutTrailingBytes', () => {
  it('leaves an archive a ZIP reader can open as it is', () => {
    const bytes = archive(100);
    expect(withoutTrailingBytes(bytes)).toBe(bytes);
    const short = new Uint8Array([...archive(100), ...new Uint8Array(1000)]);
    expect(withoutTrailingBytes(short)).toBe(short);
  });

  it('cuts off bytes after the end record, past where ZIP readers look', () => {
    const book = archive(100);
    const bytes = new Uint8Array([...book, ...new Uint8Array(200_000).fill(0x42)]);
    expect(withoutTrailingBytes(bytes)).toEqual(book);
  });

  it('passes over an end record that does not fit its central directory', () => {
    const book = archive(100);
    const stray = archive(0);
    new DataView(stray.buffer).setUint32(16, 5, true);
    const bytes = new Uint8Array([
      ...book,
      ...new Uint8Array(70_000),
      ...stray,
      ...new Uint8Array(70_000),
    ]);
    expect(withoutTrailingBytes(bytes)).toEqual(book);
  });

  it('leaves what is no ZIP at all as it is', () => {
    const bytes = new TextEncoder().encode('Bad token #1');
    expect(withoutTrailingBytes(bytes)).toBe(bytes);
  });
});
