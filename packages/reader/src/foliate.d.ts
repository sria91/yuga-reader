// The parts of the vendored foliate-js View API that src/reader.ts uses.

export interface FoliateTocItem {
  label: string;
  href: string;
  subitems?: FoliateTocItem[] | null;
}

export interface FoliateLocation {
  cfi: string;
  fraction: number;
  tocItem?: { label?: string; href?: string } | null;
}

export interface FoliateDataEvent {
  detail: { name: string; type: string | Promise<string>; data: unknown };
}

export interface FoliateBook {
  toc?: FoliateTocItem[];
  metadata?: { title?: unknown; language?: string };
  rendition?: { layout?: string };
  transformTarget?: EventTarget;
}

export interface FoliateRenderer extends HTMLElement {
  setStyles?(css: string | [string, string]): void;
  next(): Promise<void>;
  prev(): Promise<void>;
}

export interface FoliateView extends HTMLElement {
  book: FoliateBook;
  renderer: FoliateRenderer;
  lastLocation: FoliateLocation | null;
  isFixedLayout: boolean;
  open(book: File | Blob): Promise<void>;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  close(): void;
}
