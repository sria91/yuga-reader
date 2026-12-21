import type { FontFamily, ReaderSettings, Theme } from './index.ts';

export const THEMES: Record<Theme, { background: string; text: string; link: string }> = {
  light: { background: '#fafaf9', text: '#1c1917', link: '#1d4ed8' },
  sepia: { background: '#f4ecd8', text: '#433422', link: '#7c4a03' },
  dark: { background: '#1c1917', text: '#e7e5e4', link: '#93c5fd' },
};

const FONT_STACKS: Record<Exclude<FontFamily, 'original'>, string> = {
  serif: 'Georgia, "Iowan Old Style", "Times New Roman", serif',
  'sans-serif': 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  monospace: 'ui-monospace, Menlo, Consolas, monospace',
};

/** The stylesheet injected into each chapter. Overrides colours and fonts, not layout. */
export function readerCss(s: ReaderSettings): string {
  const theme = THEMES[s.theme];
  const font = s.fontFamily === 'original' ? null : FONT_STACKS[s.fontFamily];
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color-scheme: ${s.theme === 'dark' ? 'dark' : 'light'};
      color: ${theme.text} !important;
      background: ${theme.background} !important;
      font-size: ${s.fontScale}% !important;
    }
    body, p, li, blockquote, dd, div, span {
      ${font ? `font-family: ${font} !important;` : ''}
      line-height: ${s.lineHeight} !important;
    }
    body { color: inherit !important; background: none !important; }
    a:any-link { color: ${theme.link} !important; }
    img, svg, video { max-width: 100%; height: auto; }
    ${s.theme === 'dark' ? 'img { filter: brightness(0.9); }' : ''}
    aside[epub|type~="footnote"] { display: none; }
  `;
}

/** foliate-js paginator attributes. `gap` is a percentage of the page width. */
export function rendererAttributes(s: ReaderSettings): Record<string, string> {
  return {
    flow: s.flow,
    gap: `${s.marginPct}%`,
    margin: '48px',
    'max-inline-size': '720px',
    'max-column-count': '2',
  };
}
