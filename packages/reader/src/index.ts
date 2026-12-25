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
} as const;

export interface ReaderSettings {
  flow: Flow;
  theme: Theme;
  fontFamily: FontFamily;
  /** Font size as a percentage of the default, e.g. 100. */
  fontScale: number;
  lineHeight: number;
  /** Page margin as a percentage of the viewport width. */
  marginPct: number;
}

export const defaultReaderSettings: ReaderSettings = {
  flow: 'paginated',
  theme: 'light',
  fontFamily: 'original',
  fontScale: 100,
  lineHeight: 1.5,
  marginPct: 6,
};

/**
 * Makes any stored value safe to apply: unknown keys are dropped, invalid or
 * missing values fall back to the defaults, and numbers are clamped and
 * rounded to their step. Settings come from storage and may be old or edited.
 */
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

export interface ReaderController {
  /** Opens at `startAt`, or at the start of the main text. Falls back to the start if `startAt` is invalid. */
  open(
    book: ArrayBuffer | Uint8Array,
    options?: { startAt?: Cfi },
  ): Promise<{ toc: TocItem[]; layout: 'reflowable' | 'fixed' }>;
  next(): Promise<void>;
  prev(): Promise<void>;
  /** A CFI or a TOC href. */
  goTo(target: Cfi | string): Promise<void>;
  goToFraction(fraction: number): Promise<void>;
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
  on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]): () => void;
  destroy(): void;
}

import type { ReaderAnnotation, TextSelection } from './annotations.ts';
import type { SearchOptions, SearchUpdate } from './search.ts';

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
export { createReader } from './reader.ts';
export {
  SEARCH_COLOUR,
  type SearchMatch,
  type SearchOptions,
  type SearchUpdate,
} from './search.ts';
export { safeExternalUrl } from './links.ts';
export { BOOK_CSP, sanitizeDocument } from './sanitize.ts';
export { THEMES } from './styles.ts';
