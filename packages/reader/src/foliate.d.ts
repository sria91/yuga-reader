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
  /** What is on screen. */
  range?: Range | null;
  /** The section (a PDF's page) shown, from 0, of how many. */
  section?: { current: number; total: number };
}

/** An annotation as foliate-js keys it: by its CFI. */
export interface FoliateAnnotation {
  value: string;
}

export interface FoliateDataEvent {
  detail: { name: string; type: string | Promise<string>; data: unknown };
}

export interface FoliateBook {
  toc?: FoliateTocItem[];
  /** EPUBs: a chapter's raw text, and how foliate-js parses a chapter (search uses it). */
  loadText?(href: string): Promise<string>;
  loadDocument?(item: { href: string; mediaType: string }): Promise<Document>;
  metadata?: { title?: unknown; language?: string };
  rendition?: { layout?: string };
  transformTarget?: EventTarget;
  sections?: unknown[];
  /** PDFs (src/pdf.ts): redraws pages in these colours, or as printed (null). */
  setPageColors?(colors: { background: string; foreground: string } | null): void;
  /** PDFs: the pages' printed numbers, if not counted from 1. */
  pageLabels?: string[] | null;
  /** PDFs: whether any page has text. */
  hasText?(): Promise<boolean>;
  destroy?(): void;
}

export interface FoliateRenderer extends HTMLElement {
  /** Fixed layout (patches/0002): the scale pages are drawn at. */
  scale?: number;
  setStyles?(css: string | [string, string]): void;
  next(): Promise<void>;
  prev(): Promise<void>;
  nextSection(): Promise<void>;
  prevSection(): Promise<void>;
  /** `select` selects the range, too. */
  scrollToAnchor(anchor: Range, select?: boolean): Promise<void>;
  getContents(): { index: number; doc: Document }[];
}

/** foliate-js's reading aloud (tts.js): a section's blocks, as SSML. Undefined past either end. */
export interface FoliateTTS {
  doc: Document;
  start(): string | undefined;
  resume(): string | undefined;
  next(paused?: boolean): string | undefined;
  prev(paused?: boolean): string | undefined;
  from(range: Range): string | undefined;
  setMark(mark: string): void;
}

export interface FoliateView extends HTMLElement {
  book: FoliateBook;
  renderer: FoliateRenderer;
  lastLocation: FoliateLocation | null;
  isFixedLayout: boolean;
  /** A file to parse, or a book already made (a PDF, src/pdf.ts). */
  open(book: File | Blob | object): Promise<void>;
  init(options: { lastLocation?: string; showTextStart?: boolean }): Promise<void>;
  goTo(target: string | number): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  next(): Promise<void>;
  prev(): Promise<void>;
  close(): void;
  /** Draws an annotation if its section is loaded (through `draw-annotation`). */
  addAnnotation(annotation: FoliateAnnotation): Promise<unknown>;
  deleteAnnotation(annotation: FoliateAnnotation): Promise<unknown>;
  getCFI(index: number, range: Range): string;
  /** Undefined (and logged) for a target that doesn't resolve. */
  resolveNavigation(target: string): { index: number } | undefined;
  /** Draws each match with `draw` as it goes; ends with 'done'. */
  search(options: {
    query: string;
    matchCase?: boolean;
    matchWholeWords?: boolean;
    matchDiacritics?: boolean;
    draw?: unknown;
    drawOptions?: unknown;
  }): AsyncGenerator<
    | { progress: number }
    | {
        label: string;
        subitems: { cfi: string; excerpt: { pre: string; match: string; post: string } }[];
      }
    | 'done'
  >;
  clearSearch(): void;
  /** Sets up `tts` for the section shown; `highlight` is given each sentence as it is marked. */
  initTTS(granularity: 'word' | 'sentence', highlight: (range: Range) => void): Promise<void>;
  tts?: FoliateTTS;
}
