// The app type-checks this file without the reader package's own includes, so the
// vendored module's declaration has to be referenced from here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./vendor.d.ts" />
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import {
  findQuote,
  HIGHLIGHT_COLOURS,
  HIGHLIGHT_STYLES,
  normalizeText,
  type HighlightStyle,
  type ReaderAnnotation,
  type TextSelection,
} from './annotations.ts';
import type {
  FoliateAnnotation,
  FoliateLocation,
  FoliateTocItem,
  FoliateView,
} from './foliate.d.ts';
import {
  defaultReaderSettings,
  type Cfi,
  type PageZoom,
  type ReaderController,
  type ReaderEvents,
  type ReaderSettings,
  type TocItem,
} from './index.ts';
import { safeExternalUrl } from './links.ts';
import { isSanitizedType, sanitizeDocument } from './sanitize.ts';
import { SEARCH_COLOUR, sanitizedDocumentLoader, type SearchUpdate } from './search.ts';
import { parseSsml, SPEECH_COLOUR, type SpeechBlock } from './speech.ts';
import { readerCss, rendererAttributes, THEMES } from './styles.ts';
import { withoutTrailingBytes } from './zipTail.ts';

type Handlers = { [K in keyof ReaderEvents]: Set<ReaderEvents[K]> };

/**
 * Creates a reader inside `container`. One reader shows one book at a time;
 * call `destroy()` before dropping it.
 */
/**
 * The highlights of one passage, as one mark: each colour translucent over
 * the ones before, so they blend, then the underline on top.
 */
function drawStyles(rects: DOMRectList, { styles }: { styles: HighlightStyle[] }): SVGElement {
  const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  for (const style of HIGHLIGHT_STYLES) {
    if (!styles.includes(style)) continue;
    g.append(
      style === 'underline'
        ? Overlayer.underline(rects, { color: HIGHLIGHT_COLOURS.underline, width: 2 })
        : Overlayer.highlight(rects, { color: HIGHLIGHT_COLOURS[style] }),
    );
  }
  return g;
}

export async function createReader(container: HTMLElement): Promise<ReaderController> {
  await import('../vendor/foliate-js/view.js');
  const view = document.createElement('foliate-view') as FoliateView;
  view.style.display = 'block';
  view.style.width = '100%';
  view.style.height = '100%';
  container.append(view);

  const handlers: Handlers = {
    relocate: new Set(),
    error: new Set(),
    'external-link': new Set(),
    selection: new Set(),
    'annotation-click': new Set(),
    'annotation-moved': new Set(),
  };
  let settings: ReaderSettings = { ...defaultReaderSettings };
  let opened = false;
  let pdf = false;

  const emitError = (e: unknown) => {
    const error = e instanceof Error ? e : new Error(String(e));
    if (handlers.error.size === 0) console.error(error);
    for (const h of handlers.error) h(error);
  };

  view.addEventListener('relocate', (e) => {
    const loc = (e as CustomEvent<FoliateLocation>).detail;
    if (!loc?.cfi) return;
    const tocItem = loc.tocItem?.href
      ? { label: loc.tocItem.label ?? '', href: loc.tocItem.href }
      : undefined;
    const text = loc.range ? normalizeText(loc.range.toString()).slice(0, 120) : '';
    const page = pdf && loc.section ? loc.section.current + 1 : undefined;
    for (const h of handlers.relocate)
      h({
        cfi: loc.cfi as Cfi,
        fraction: loc.fraction ?? 0,
        ...(tocItem && { tocItem }),
        ...(text && { text }),
        ...(page && { page }),
      });
  });

  // The book's highlights, by id and by CFI. foliate-js keys what it draws by
  // CFI, so the highlights of one CFI are drawn together, as one mark.
  const annotations = new Map<string, ReaderAnnotation>();
  const idsAt = new Map<string, string[]>();
  const place = (a: ReaderAnnotation) => idsAt.set(a.cfi, [...(idsAt.get(a.cfi) ?? []), a.id]);
  const at = (cfi: string) => (idsAt.get(cfi) ?? []).flatMap((id) => annotations.get(id) ?? []);
  // Moved once already this session: drawn where they are, never chased again.
  const moved = new Set<string>();
  const sectionOf = (cfi: string) => view.resolveNavigation(cfi)?.index;
  const draw = (annotation: FoliateAnnotation, remove = false) =>
    (remove ? view.deleteAnnotation(annotation) : view.addAnnotation(annotation)).catch(emitError);

  // A chapter has loaded: draw its highlights.
  view.addEventListener('create-overlay', (e) => {
    const { index } = (e as CustomEvent<{ index: number }>).detail;
    for (const cfi of idsAt.keys()) if (sectionOf(cfi) === index) void draw({ value: cfi });
    if (spoken && sectionOf(spoken) === index) void draw({ value: spoken });
  });

  view.addEventListener('draw-annotation', (e) => {
    const {
      draw: paint,
      annotation,
      doc,
      range,
    } = (
      e as CustomEvent<{
        draw: (func: unknown, options: unknown) => void;
        annotation: FoliateAnnotation;
        doc?: Document;
        range?: Range;
      }>
    ).detail;
    if (annotation.value === spoken) {
      paint(Overlayer.highlight, { color: SPEECH_COLOUR });
      return;
    }
    const group = at(annotation.value);
    const a = group[0];
    if (!a) return;
    // The CFI finds other text than was highlighted: look for the quote.
    if (
      doc &&
      range &&
      !moved.has(a.id) &&
      normalizeText(range.toString()) !== normalizeText(a.text)
    ) {
      const found = findQuote(doc, a.text);
      const index = sectionOf(a.cfi);
      if (found && index !== undefined) {
        const cfi = view.getCFI(index, found) as Cfi;
        idsAt.delete(a.cfi);
        for (const g of group) {
          moved.add(g.id);
          annotations.set(g.id, { ...g, cfi });
          place({ ...g, cfi });
        }
        void draw({ value: cfi });
        for (const g of group) for (const h of handlers['annotation-moved']) h(g.id, cfi);
        return;
      }
    }
    paint(drawStyles, { styles: group.map((g) => g.style) });
  });

  // Where a range in a chapter is, relative to the container.
  const onScreen = (range: Range, doc: Document): TextSelection['rect'] => {
    const r = range.getBoundingClientRect();
    const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
    const box = container.getBoundingClientRect();
    return {
      left: r.left + (frame?.left ?? 0) - box.left,
      top: r.top + (frame?.top ?? 0) - box.top,
      width: r.width,
      height: r.height,
    };
  };

  view.addEventListener('show-annotation', (e) => {
    const { value, range } = (e as CustomEvent<{ value: string; range: Range }>).detail;
    const ids = idsAt.get(value);
    const doc = range.startContainer.ownerDocument;
    if (ids?.length && doc)
      for (const h of handlers['annotation-click']) h(ids, onScreen(range, doc));
  });

  // Reading aloud: the sentence being spoken, highlighted.
  let spoken: string | null = null;
  const unmarkSpoken = () => {
    if (spoken) void draw({ value: spoken }, true);
    spoken = null;
  };
  const showSpoken = (range: Range) => {
    const [content] = view.renderer.getContents();
    if (!content) return;
    unmarkSpoken();
    spoken = view.getCFI(content.index, range);
    void draw({ value: spoken });
    // Turn to its page, unless it is on the one shown.
    const shown = view.lastLocation?.range;
    let onPage = false;
    try {
      onPage =
        !!shown &&
        range.compareBoundaryPoints(Range.START_TO_START, shown) >= 0 &&
        range.compareBoundaryPoints(Range.START_TO_END, shown) <= 0;
    } catch {
      // In another chapter than the page shown.
    }
    if (!onPage) view.renderer.scrollToAnchor(range).catch(emitError);
  };
  const speechReady = async () => {
    await view.initTTS('sentence', showSpoken);
    return view.tts!;
  };
  /** Turns to the next (or previous) chapter; false if there is none. */
  const toSection = async (step: 1 | -1) => {
    const before = view.renderer.getContents()[0]?.index;
    await (step === 1 ? view.renderer.nextSection() : view.renderer.prevSection()).catch(() => {});
    const after = view.renderer.getContents()[0]?.index;
    return after !== undefined && after !== before;
  };
  /**
   * The first block with words from `first`: on through the chapter with
   * `step`, then into the next chapters (from their start).
   */
  const speakableFrom = async (
    first: string | undefined,
    step: 'next' | 'prev',
  ): Promise<SpeechBlock | null> => {
    let ssml = first;
    // Chapters of images only, front matter: skip, but not forever.
    for (let tries = 0; tries < 200; tries++) {
      if (ssml !== undefined) {
        const block = parseSsml(ssml);
        if (block.segments.length) return block;
        ssml = (await speechReady())[step]();
        continue;
      }
      if (!(await toSection(step === 'next' ? 1 : -1))) return null;
      ssml = (await speechReady()).start();
    }
    return null;
  };

  // The chapter whose text was last selected, to clear it.
  let selectedIn: Document | null = null;

  // One search at a time: a newer one, or clearing, ends the one before.
  let searchRun = 0;
  let searching: Promise<void> = Promise.resolve();

  // Keys pressed after clicking into the book go to its iframe, never reaching
  // the app's shortcuts. Re-dispatch them on the app's window; if the app
  // handles one (preventDefault), cancel the original too.
  const host = container.ownerDocument.defaultView ?? window;
  view.addEventListener('load', (e) => {
    const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
    // Reports the selection once it settles: on release, or as handles are
    // dragged on a touch screen.
    let settling: ReturnType<typeof setTimeout> | undefined;
    const reportSelection = () => {
      clearTimeout(settling);
      const selection = doc.getSelection();
      const range =
        selection && !selection.isCollapsed && selection.rangeCount
          ? selection.getRangeAt(0)
          : null;
      const text = range ? normalizeText(range.toString()) : '';
      if (!range || !text) {
        if (selectedIn === doc) {
          selectedIn = null;
          for (const h of handlers.selection) h(null);
        }
        return;
      }
      selectedIn = doc;
      const cfi = view.getCFI(index, range) as Cfi;
      for (const h of handlers.selection) h({ cfi, text, rect: onScreen(range, doc) });
    };
    doc.addEventListener('pointerup', () => setTimeout(reportSelection));
    doc.addEventListener('keyup', reportSelection);
    doc.addEventListener('selectionchange', () => {
      clearTimeout(settling);
      settling = setTimeout(reportSelection, 400);
    });
    doc.addEventListener('keydown', (event) => {
      if (isEditable(event.target)) return;
      const forwarded = new KeyboardEvent('keydown', {
        key: event.key,
        code: event.code,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
        shiftKey: event.shiftKey,
        repeat: event.repeat,
        bubbles: true,
        cancelable: true,
      });
      if (!host.dispatchEvent(forwarded)) event.preventDefault();
    });
  });

  // Never let a book open windows. The app decides what to do with external
  // links, and only sees those safe to open (see `safeExternalUrl`).
  view.addEventListener('external-link', (e) => {
    e.preventDefault();
    const url = safeExternalUrl((e as CustomEvent<{ href_: string }>).detail.href_);
    if (url) for (const h of handlers['external-link']) h(url);
  });

  function applyToRenderer() {
    if (!opened) return;
    for (const [name, value] of Object.entries(rendererAttributes(settings))) {
      view.renderer.setAttribute(name, value);
    }
    if (view.isFixedLayout) view.renderer.setAttribute('zoom', zoomAttribute(settings.pageZoom));
    view.renderer.setStyles?.(readerCss(settings));
    const theme = THEMES[settings.theme];
    view.style.background = theme.background;
    view.book.setPageColors?.(
      settings.darkenPages && settings.theme !== 'light'
        ? { background: theme.background, foreground: theme.text }
        : null,
    );
  }

  return {
    async open(book, options) {
      if (opened) throw new Error('This reader already has a book open');
      const raw = book instanceof Uint8Array ? book : new Uint8Array(book);
      pdf = isPdf(raw);
      // pdf.js draws pages itself, with no scripts (see src/pdf.ts): only an
      // EPUB's chapters go through the sanitiser. A PDF's bytes go to pdf.js as
      // they are, never through a Blob, which WebKit can't read back when large.
      if (pdf) {
        const { makePDF } = await import('./pdf.ts');
        await view.open(await makePDF(raw.slice()));
      } else {
        await view.open(
          new File([withoutTrailingBytes(raw).slice()], 'book.epub', {
            type: 'application/epub+zip',
          }),
        );
      }
      opened = true;
      // Search parses chapters itself: as they are shown, so its CFIs fit.
      const epub = view.book;
      if (!pdf && epub.loadText && epub.loadDocument) {
        epub.loadDocument = sanitizedDocumentLoader({
          loadText: epub.loadText.bind(epub),
        });
      }

      if (!pdf)
        view.book.transformTarget?.addEventListener('data', (event) => {
          const { detail } = event as unknown as { detail: { type: unknown; data: unknown } };
          const data = detail.data;
          detail.data = Promise.all([detail.type, data]).then(async ([type, value]) => {
            if (typeof type !== 'string' || !isSanitizedType(type)) return value;
            const text = value instanceof Blob ? await value.text() : String(value ?? '');
            return sanitizeDocument(text, type);
          });
        });

      applyToRenderer();
      const startAt = options?.startAt;
      try {
        await view.init(startAt ? { lastLocation: startAt } : { showTextStart: true });
      } catch (e) {
        // A stale or invalid CFI must never make a book unopenable.
        if (!startAt) throw e;
        emitError(e);
        await view.init({ showTextStart: true });
      }
      const toc = (view.book.toc ?? []).map(toTocItem);
      if (!pdf) return { toc, layout: view.isFixedLayout ? 'fixed' : 'reflowable', format: 'epub' };
      return {
        toc,
        layout: 'fixed',
        format: 'pdf',
        pages: view.book.sections?.length ?? 0,
        ...(view.book.pageLabels && { pageLabels: view.book.pageLabels }),
        noText: !(await view.book.hasText?.()),
      };
    },
    next: () => view.next(),
    prev: () => view.prev(),
    async goTo(target) {
      await view.goTo(target);
    },
    goToFraction: (fraction) => view.goToFraction(fraction),
    zoom() {
      const scale = opened && view.isFixedLayout ? view.renderer.scale : undefined;
      return scale ? Math.round(scale * 100) : null;
    },
    async goToPage(page) {
      const count = view.book.sections?.length ?? 0;
      if (!opened || !count) return;
      await view.goTo(Math.min(count, Math.max(1, Math.round(page))) - 1);
    },
    applySettings(partial) {
      settings = { ...settings, ...partial };
      applyToRenderer();
    },
    setAnnotations(list) {
      const before = [...idsAt.keys()];
      annotations.clear();
      idsAt.clear();
      for (const a of list) {
        annotations.set(a.id, a);
        place(a);
      }
      if (!opened) return;
      for (const cfi of before) void draw({ value: cfi }, true);
      for (const cfi of idsAt.keys()) void draw({ value: cfi });
    },
    async *search(query, options) {
      const run = ++searchRun;
      // The one before stops at its next chapter; then its marks can go.
      await searching;
      if (run !== searchRun || !opened || !query.trim()) return;
      let finished!: () => void;
      searching = new Promise((resolve) => (finished = resolve));
      try {
        for await (const found of view.search({
          query,
          matchCase: options?.matchCase ?? false,
          matchWholeWords: options?.wholeWords ?? false,
          draw: Overlayer.outline,
          drawOptions: { color: SEARCH_COLOUR, width: 2 },
        })) {
          if (run !== searchRun) return;
          if (found === 'done') return;
          const update: SearchUpdate =
            'progress' in found
              ? { kind: 'progress', fraction: found.progress }
              : {
                  kind: 'matches',
                  chapter: found.label.trim() || 'Untitled',
                  matches: found.subitems.map((m) => ({ cfi: m.cfi as Cfi, excerpt: m.excerpt })),
                };
          yield update;
        }
      } catch (e) {
        emitError(e);
      } finally {
        // Stopped by clearing or a newer search: the chapter it was on may
        // have been outlined after the marks were cleared.
        if (run !== searchRun) view.clearSearch();
        finished();
      }
    },
    speech: {
      async start() {
        if (!opened) return null;
        const tts = await speechReady();
        const shown = view.lastLocation?.range;
        let ssml: string | undefined;
        try {
          ssml = shown ? tts.from(shown) : tts.start();
        } catch {
          // The page's start isn't in a block (a chapter's end): its first.
          ssml = tts.start();
        }
        return speakableFrom(ssml, 'next');
      },
      async resume() {
        if (!opened) return null;
        return speakableFrom((await speechReady()).resume(), 'next');
      },
      async next() {
        if (!opened) return null;
        return speakableFrom((await speechReady()).next(), 'next');
      },
      async prev() {
        if (!opened) return null;
        return speakableFrom((await speechReady()).prev(), 'prev');
      },
      mark(name) {
        view.tts?.setMark(name);
      },
      stop() {
        unmarkSpoken();
      },
    },
    clearSearch() {
      searchRun++;
      if (opened) view.clearSearch();
    },
    clearSelection() {
      selectedIn?.getSelection()?.removeAllRanges();
      if (selectedIn) {
        selectedIn = null;
        for (const h of handlers.selection) h(null);
      }
    },
    on(event, handler) {
      (handlers[event] as Set<typeof handler>).add(handler);
      return () => (handlers[event] as Set<typeof handler>).delete(handler);
    },
    destroy() {
      for (const set of Object.values(handlers)) set.clear();
      view.close();
      view.book?.destroy?.();
      view.remove();
    },
  };
}

/** Whether `bytes` are a PDF: `%PDF-` in the first KiB, as the core decides. */
export function isPdf(bytes: Uint8Array): boolean {
  const head = bytes.subarray(0, 1024);
  for (let i = 0; i + 5 <= head.length; i++)
    if (
      head[i] === 0x25 &&
      head[i + 1] === 0x50 &&
      head[i + 2] === 0x44 &&
      head[i + 3] === 0x46 &&
      head[i + 4] === 0x2d
    )
      return true;
  return false;
}

/** foliate-js fixed-layout's `zoom`: a fit, or a scale (1 is the printed size). */
function zoomAttribute(zoom: PageZoom): string {
  return typeof zoom === 'number' ? String(zoom / 100) : zoom;
}

function toTocItem(item: FoliateTocItem): TocItem {
  return {
    label: item.label?.trim() || 'Untitled',
    href: item.href,
    children: (item.subitems ?? []).map(toTocItem),
  };
}

function isEditable(target: EventTarget | null): boolean {
  // The target lives in the book's realm, so `instanceof HTMLElement` would fail.
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  return el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}
