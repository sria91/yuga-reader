import { describe, expect, it } from 'vitest';
import { defaultReaderSettings } from './index.ts';
import { readerCss, rendererAttributes, THEMES } from './styles.ts';

describe('reader styles', () => {
  it('applies theme colours, font scale and line height', () => {
    const css = readerCss({
      ...defaultReaderSettings,
      theme: 'sepia',
      fontScale: 120,
      lineHeight: 1.8,
    });
    expect(css).toContain(THEMES.sepia.background);
    expect(css).toContain('font-size: 120%');
    expect(css).toContain('line-height: 1.8');
  });

  it('quotes custom font names', () => {
    expect(readerCss({ ...defaultReaderSettings, fontFamily: 'Literata' })).toContain(
      '"Literata", serif',
    );
  });

  it('maps flow and margins to paginator attributes', () => {
    expect(
      rendererAttributes({ ...defaultReaderSettings, flow: 'scrolled', marginPct: 10 }),
    ).toMatchObject({
      flow: 'scrolled',
      gap: '10%',
    });
  });
});
