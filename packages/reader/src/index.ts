/**
 * @yuga/reader: typed wrapper around foliate-js.
 *
 * Phase 0 defines the public API only. Phase 1 vendors foliate-js into
 * `packages/reader/vendor/foliate-js` (pinned commit) and implements it.
 * Book content is untrusted: render it sandboxed, with scripts and network
 * access blocked (docs/DEVELOPMENT_PLAN.md §6.7).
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
  tocItem?: TocItem;
}

export interface ReaderEvents {
  relocate: (e: RelocateEvent) => void;
  error: (e: Error) => void;
}

export interface ReaderController {
  open(book: ArrayBuffer, options?: { startAt?: Cfi }): Promise<{ toc: TocItem[] }>;
  next(): Promise<void>;
  prev(): Promise<void>;
  goTo(target: Cfi | string): Promise<void>;
  applySettings(settings: Partial<ReaderSettings>): void;
  on<K extends keyof ReaderEvents>(event: K, handler: ReaderEvents[K]): () => void;
  destroy(): void;
}
