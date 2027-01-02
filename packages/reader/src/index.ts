/**
 * @yuga/reader: typed wrapper around foliate-js (vendored at a pinned commit in
 * `vendor/foliate-js`). Book content is untrusted: every chapter is sanitised
 * and gets a CSP that blocks scripts and network access (src/sanitize.ts,
 * docs/DEVELOPMENT_PLAN.md §6.7).
 */

/** An EPUB Canonical Fragment Identifier, e.g. `epubcfi(/6/4!/4/2/1:0)`. */
export type Cfi = string & { readonly __brand: 'Cfi' };

export type Flow = 'paginated' | 'scrolled';
export type Theme = 'light' | 'sepia' | 'dark';

/** `original` keeps the book's own fonts. */
export const FONT_FAMILIES = ['original', 'serif', 'sans-serif', 'monospace'] as const;
export type FontFamily = (typeof FONT_FAMILIES)[number];
export const THEME_NAMES = ['light', 'sepia', 'dark'] as const;

/** Allowed ranges. Values outside them are clamped by `normalizeSettings`. */
export const SETTING_LIMITS = {
  fontScale: { min: 60, max: 250, step: 10 },
  lineHeight: { min: 1, max: 2.4, step: 0.1 },
  marginPct: { min: 0, max: 20, step: 2 },
  speechRate: { min: 0.5, max: 2, step: 0.25 },
} as const;

/** A fixed-layout page's zoom: fitted to the screen, or a percentage of its printed size. */
export type PageZoom = 'fit-page' | 'fit-width' | number;
export const PAGE_ZOOM_LIMITS = { min: 50, max: 400, step: 25 } as const;

/** The zoom after `pageZoom` one step in (1) or out (-1), from `fitted` (the fitted zoom, in percent). */
export function stepZoom(pageZoom: PageZoom, step: 1 | -1, fitted = 100): number {
  const { min, max, step: by } = PAGE_ZOOM_LIMITS;
  const from = typeof pageZoom === 'number' ? pageZoom : fitted;
  const next = step === 1 ? Math.floor(from / by) * by + by : Math.ceil(from / by) * by - by;
  return Math.min(max, Math.max(min, next));
}

export interface ReaderSettings {
  flow: Flow;
  theme: Theme;
  fontFamily: FontFamily;
  /** Font size as a percentage of the default, e.g. 100. */
  fontScale: number;
  lineHeight: number;
  /** Page margin as a percentage of the viewport width. */
  marginPct: number;
  /** Reading aloud: 1 is the voice's normal speed. */
  speechRate: number;
  /** Fixed-layout books (PDFs, comics): how big a page is drawn. */
  pageZoom: PageZoom;
  /**
   * PDFs: show pages in the theme's colours when it is dark or sepia, dark
   * ink as its text and paper as its background, pictures too. Off, pages
   * stay as printed.
   */
  darkenPages: boolean;
}

export const defaultReaderSettings: ReaderSettings = {
  flow: 'paginated',
  theme: 'light',
  fontFamily: 'original',
  fontScale: 100,
  lineHeight: 1.5,
  marginPct: 6,
  speechRate: 1,
  pageZoom: 'fit-page',
  darkenPages: false,
};

/**
 * Makes any stored value safe to apply: unknown keys are dropped, invalid or
 * missing values fall back to the defaults, and numbers are clamped and
 * rounded to their step. Settings come from storage and may be old or edited.
 */
function zoom(x: unknown): PageZoom {
  if (x === 'fit-page' || x === 'fit-width') return x;
  if (typeof x !== 'number' || !Number.isFinite(x)) return defaultReaderSettings.pageZoom;
  const { min, max, step } = PAGE_ZOOM_LIMITS;
  return Math.round(Math.min(max, Math.max(min, x)) / step) * step;
}

export function normalizeSettings(value: unknown): ReaderSettings {
  const v = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const pick = <T extends string>(allowed: readonly T[], x: unknown, fallback: T): T =>
    allowed.includes(x as T) ? (x as T) : fallback;
  const num = (key: keyof typeof SETTING_LIMITS): number => {
    const { min, max, step } = SETTING_LIMITS[key];
    const x = v[key];
    if (typeof x !== 'number' || !Number.isFinite(x)) return defaultReaderSettings[key];
    const clamped = Math.min(max, Math.max(min, x));
    return Math.round(Math.round(clamped / step) * step * 100) / 100;
  };
  return {
    flow: pick(['paginated', 'scrolled'], v.flow, defaultReaderSettings.flow),
    theme: pick(THEME_NAMES, v.theme, defaultReaderSettings.theme),
    fontFamily: pick(FONT_FAMILIES, v.fontFamily, defaultReaderSettings.fontFamily),
    fontScale: num('fontScale'),
    lineHeight: num('lineHeight'),
    marginPct: num('marginPct'),
    speechRate: num('speechRate'),
    pageZoom: zoom(v.pageZoom),
    darkenPages:
      typeof v.darkenPages === 'boolean' ? v.darkenPages : defaultReaderSettings.darkenPages,
  };
}

export interface TocItem {
  label: string;
  href: string;
  children: TocItem[];
}

export interface RelocateEvent {
  cfi: Cfi;
  /** 0–1 over the whole book. */
  fraction: number;
  /** The TOC entry the current position falls under. */
  tocItem?: Pick<TocItem, 'label' | 'href'>;
  /** How the page begins, up to 120 characters: a bookmark's label. */
  text?: string;
  /** PDFs: the page shown, from 1. */
  page?: number;
}

export interface ReaderEvents {
  relocate: (e: RelocateEvent) => void;
  /** Non-fatal problems, e.g. a saved position that no longer resolves. */
  error: (e: Error) => void;
  /**
   * A link to outside the book was activated: an http(s) or mailto URL, already
   * normalised (see `safeExternalUrl`). The reader never opens it itself.
   */
  'external-link': (url: string) => void;
  /** Text was selected in the book, or the selection was cleared (null). */
  selection: (selection: TextSelection | null) => void;
  /**
   * A highlight was tapped: the ids of every highlight of that passage (one
   * passage can have several colours and an underline), and where it is on
   * screen (as a selection's `rect`).
   */
  'annotation-click': (ids: string[], rect: TextSelection['rect']) => void;
  /**
   * A highlight's CFI no longer found its text, which the reader found again
   * elsewhere in the chapter: its new CFI, to keep.
   */
  'annotation-moved': (id: string, cfi: Cfi) => void;
}

export type BookFormat = 'epub' | 'pdf';

export interface OpenedBook {
  toc: TocItem[];
  layout: 'reflowable' | 'fixed';
  format: BookFormat;
  /** PDFs: the number of pages. */
  pages?: number;
  /**
   * PDFs: each page's printed number, as the PDF names them ("xii", "1"),
   * when they differ from counting pages from 1 (see `pageName`).
   */
  pageLabels?: string[];
  /** PDFs: true when no page has text (a scan), so nothing can be selected, searched or read aloud. */
  noText?: boolean;
}

export interface ReaderController {
  /** Opens at `startAt`, or at the start of the main text. Falls back to the start if `startAt` is invalid. */
  open(book: ArrayBuffer | Uint8Array, options?: { startAt?: Cfi }): Promise<OpenedBook>;
  next(): Promise<void>;
  prev(): Promise<void>;
  /** A CFI or a TOC href. */
  goTo(target: Cfi | string): Promise<void>;
  goToFraction(fraction: number): Promise<void>;
  /** PDFs: shows page `page`, from 1 (clamped to the book). */
  goToPage(page: number): Promise<void>;
  /** Fixed-layout books: the zoom shown, as a percentage of the printed size. */
  zoom(): number | null;
  applySettings(settings: Partial<ReaderSettings>): void;
  /** The book's highlights, replacing any shown before; drawn as their chapters load. */
  setAnnotations(annotations: ReaderAnnotation[]): void;
  /** Clears the book's text selection. */
  clearSelection(): void;
  /**
   * Searches the book, outlining each match as it is found. Starting another
   * search stops this one; so does `clearSearch`, which also removes the marks.
   */
  search(query: string, options?: SearchOptions): AsyncGenerator<SearchUpdate>;
  clearSearch(): void;
  /**
   * Reading aloud, a block (paragraph, heading) at a time, in sentences. Each
   * call gives the block to speak, or null at the end of the book. The app
   * speaks the segments and calls `mark` as each starts, which highlights the
   * sentence and turns to its page.
   */
  speech: {
    /** From the start of the page shown. */
    start(): Promise<SpeechBlock | null>;
    /** The block it stopped in, from the sentence last marked. */
    resume(): Promise<SpeechBlock | null>;
    /** The next block, into the next chapter at the end of this one. */
    next(): Promise<SpeechBlock | null>;
    /** The block before, or the start of the chapter before. */
    prev(): Promise<SpeechBlock | null>;
    mark(name: string): void;
    /** Removes the highlight. */
    stop(): void;
  };
  on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]): () => void;
  destroy(): void;
}

import type { ReaderAnnotation, TextSelection } from './annotations.ts';
import type { SearchOptions, SearchUpdate } from './search.ts';
import type { SpeechBlock } from './speech.ts';

export {
  cfiStart,
  cfiWithin,
  compareCfi,
  HIGHLIGHT_COLOURS,
  HIGHLIGHT_STYLES,
  normalizeText,
  type HighlightStyle,
  type ReaderAnnotation,
  type TextSelection,
} from './annotations.ts';
export { createReader, isPdf } from './reader.ts';

/**
 * A PDF's first page, as a JPEG at most `maxHeight` pixels high: its cover.
 * pdf.js loads only when this is first called.
 */
export async function renderPdfCover(bytes: Uint8Array, maxHeight?: number): Promise<Blob> {
  const { renderPdfCover } = await import('./pdf.ts');
  return renderPdfCover(bytes, maxHeight);
}
export {
  parseSsml,
  SPEECH_COLOUR,
  speakable,
  type SpeechBlock,
  type SpeechSegment,
} from './speech.ts';
export {
  SEARCH_COLOUR,
  type SearchMatch,
  type SearchOptions,
  type SearchUpdate,
} from './search.ts';
export { safeExternalUrl } from './links.ts';
export { findPage, pageName } from './pages.ts';
export { BOOK_CSP, sanitizeDocument } from './sanitize.ts';
export { THEMES } from './styles.ts';
