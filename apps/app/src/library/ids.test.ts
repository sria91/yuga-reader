import { describe, expect, it } from 'vitest';
import { uuidv7 } from './ids.ts';

describe('uuidv7', () => {
  it('has the v7 version and RFC variant bits', () => {
    expect(uuidv7()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('encodes the timestamp so ids sort by creation time', () => {
    const t = Date.UTC(2026, 11, 21);
    expect(uuidv7(t).replace(/-/g, '').slice(0, 12)).toBe(t.toString(16).padStart(12, '0'));
    expect(uuidv7(t) < uuidv7(t + 1)).toBe(true);
  });
});
