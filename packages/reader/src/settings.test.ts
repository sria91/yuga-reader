import { describe, expect, it } from 'vitest';
import { defaultReaderSettings, isPdf, normalizeSettings, stepZoom } from './index.ts';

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
      pageZoom: 150,
      darkenPages: true,
    };
    expect(normalizeSettings(s)).toEqual(s);
    expect(normalizeSettings({ pageZoom: 'fit-width' }).pageZoom).toBe('fit-width');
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

describe('page zoom', () => {
  it('keeps a zoom to its range and steps, or a fit', () => {
    expect(normalizeSettings({ pageZoom: 1000 }).pageZoom).toBe(400);
    expect(normalizeSettings({ pageZoom: 10 }).pageZoom).toBe(50);
    expect(normalizeSettings({ pageZoom: 137 }).pageZoom).toBe(125);
    expect(normalizeSettings({ pageZoom: 'huge' }).pageZoom).toBe('fit-page');
    expect(normalizeSettings({ darkenPages: 'yes' }).darkenPages).toBe(false);
  });

  it('steps from the zoom shown when the page was fitted', () => {
    expect(stepZoom('fit-page', 1, 83)).toBe(100);
    expect(stepZoom('fit-width', -1, 83)).toBe(75);
    expect(stepZoom(100, 1)).toBe(125);
    expect(stepZoom(100, -1)).toBe(75);
    expect(stepZoom(400, 1)).toBe(400);
    expect(stepZoom(50, -1)).toBe(50);
  });
});

describe('isPdf', () => {
  const bytes = (s: string) => new TextEncoder().encode(s);
  it('finds the PDF header in the first KiB, as the core does', () => {
    expect(isPdf(bytes('%PDF-1.7\n...'))).toBe(true);
    expect(isPdf(bytes(`${' '.repeat(500)}%PDF-1.4`))).toBe(true);
    expect(isPdf(bytes(`${' '.repeat(1020)}%PDF-1.4`))).toBe(false);
    expect(isPdf(bytes('PK\u0003\u0004mimetypeapplication/epub+zip'))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });
});
