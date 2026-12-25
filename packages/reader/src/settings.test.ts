import { describe, expect, it } from 'vitest';
import { defaultReaderSettings, normalizeSettings } from './index.ts';

describe('normalizeSettings', () => {
  it('returns the defaults for missing or non-object values', () => {
    for (const v of [undefined, null, 'dark', 42, []])
      expect(normalizeSettings(v)).toEqual(defaultReaderSettings);
  });

  it('keeps valid values', () => {
    const s = {
      flow: 'scrolled',
      theme: 'dark',
      fontFamily: 'monospace',
      fontScale: 140,
      lineHeight: 1.8,
      marginPct: 10,
      speechRate: 1.5,
    };
    expect(normalizeSettings(s)).toEqual(s);
  });

  it('replaces invalid enum values and drops unknown keys', () => {
    expect(
      normalizeSettings({
        theme: 'neon',
        flow: 'sideways',
        fontFamily: 'Comic Sans',
        evil: '<script>',
      }),
    ).toEqual(defaultReaderSettings);
  });

  it('clamps and rounds numbers to their step', () => {
    expect(normalizeSettings({ fontScale: 1000, lineHeight: 0.2, marginPct: 7 })).toMatchObject({
      fontScale: 250,
      lineHeight: 1,
      marginPct: 8,
    });
    expect(normalizeSettings({ lineHeight: 1.6300001 }).lineHeight).toBe(1.6);
    expect(normalizeSettings({ speechRate: 9 }).speechRate).toBe(2);
    expect(normalizeSettings({ speechRate: 1.1 }).speechRate).toBe(1);
    expect(normalizeSettings({ fontScale: Number.NaN, marginPct: '12' })).toMatchObject({
      fontScale: defaultReaderSettings.fontScale,
      marginPct: defaultReaderSettings.marginPct,
    });
  });
});
