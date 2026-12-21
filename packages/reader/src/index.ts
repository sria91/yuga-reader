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

export interface ReaderSettings {
  flow: Flow;
  theme: Theme;
  fontFamily: string;
  /** Font size as a percentage of the default, e.g. 100. */
  fontScale: number;
  lineHeight: number;
  /** Page margin as a percentage of the viewport width. */
  marginPct: number;
}

export const defaultReaderSettings: ReaderSettings = {
  flow: 'paginated',
  theme: 'light',
  fontFamily: 'serif',
  fontScale: 100,
  lineHeight: 1.5,
  marginPct: 6,
};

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
}

export interface ReaderEvents {
  relocate: (e: RelocateEvent) => void;
  /** Non-fatal problems, e.g. a saved position that no longer resolves. */
  error: (e: Error) => void;
  /** A link to outside the book was activated. The reader never opens it itself. */
  'external-link': (href: string) => void;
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
  on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]): () => void;
  destroy(): void;
}

export { createReader } from './reader.ts';
export { BOOK_CSP, sanitizeDocument } from './sanitize.ts';
export { THEMES } from './styles.ts';
