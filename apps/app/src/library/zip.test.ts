import { describe, expect, it } from 'vitest';
import { crc32, zip } from './zip.ts';

const bytes = (s: string) => new TextEncoder().encode(s);

describe('zip', () => {
  it('computes CRC-32 as zip does', () => {
    expect(crc32(bytes('hello'))).toBe(0x3610a686);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it('stores each file with its name, and a directory that finds them', () => {
    const out = zip(
      [
        { name: 'Emma.md', data: bytes('# Emma\n') },
        { name: 'Œuvres/Café.md', data: bytes('ok') },
      ],
      new Date(2026, 11, 25, 10, 30, 0),
    );
    const view = new DataView(out.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(new TextDecoder().decode(out.slice(30, 37))).toBe('Emma.md');
    expect(new TextDecoder().decode(out.slice(37, 44))).toBe('# Emma\n');
    // The end record says where the directory starts, and how many files.
    const end = out.length - 22;
    expect(view.getUint32(end, true)).toBe(0x06054b50);
    expect(view.getUint16(end + 10, true)).toBe(2);
    const directory = view.getUint32(end + 16, true);
    expect(view.getUint32(directory, true)).toBe(0x02014b50);
    // The second entry's name is UTF-8, flagged so.
    const second = directory + 46 + 'Emma.md'.length;
    expect(view.getUint16(second + 8, true)).toBe(0x0800);
    const name = bytes('Œuvres/Café.md');
    expect(view.getUint16(second + 28, true)).toBe(name.length);
    expect(new TextDecoder().decode(out.slice(second + 46, second + 46 + name.length))).toBe(
      'Œuvres/Café.md',
    );
  });
});
