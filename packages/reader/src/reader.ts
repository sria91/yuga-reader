// The app type-checks this file without the reader package's own includes, so the
// vendored module's declaration has to be referenced from here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./vendor.d.ts" />
import { Overlayer } from '../vendor/foliate-js/overlayer.js';
import {
  findQuote,
  HIGHLIGHT_COLOURS,
  normalizeText,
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
  type ReaderController,
  type ReaderEvents,
  type ReaderSettings,
  type TocItem,
} from './index.ts';
import { safeExternalUrl } from './links.ts';
import { isSanitizedType, sanitizeDocument } from './sanitize.ts';
import { SEARCH_COLOUR, sanitizedDocumentLoader, type SearchUpdate } from './search.ts';
import { readerCss, rendererAttributes, THEMES } from './styles.ts';

type Handlers = { [K in keyof ReaderEvents]: Set<ReaderEvents[K]> };

/**
 * Creates a reader inside `container`. One reader shows one book at a time;
 * call `destroy()` before dropping it.
 */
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
    for (const h of handlers.relocate)
      h({
        cfi: loc.cfi as Cfi,
        fraction: loc.fraction ?? 0,
        ...(tocItem && { tocItem }),
        ...(text && { text }),
      });
  });

  // The book's highlights, by id and by CFI (foliate-js keys them by CFI).
  const annotations = new Map<string, ReaderAnnotation>();
  const idAt = new Map<string, string>();
  // Moved once already this session: drawn where they are, never chased again.
  const moved = new Set<string>();
  const sectionOf = (cfi: string) => view.resolveNavigation(cfi)?.index;
  const draw = (annotation: FoliateAnnotation, remove = false) =>
    (remove ? view.deleteAnnotation(annotation) : view.addAnnotation(annotation)).catch(emitError);

  // A chapter has loaded: draw its highlights.
  view.addEventListener('create-overlay', (e) => {
    const { index } = (e as CustomEvent<{ index: number }>).detail;
    for (const a of annotations.values())
      if (sectionOf(a.cfi) === index) void draw({ value: a.cfi });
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
    const id = idAt.get(annotation.value);
    const a = id && annotations.get(id);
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
        moved.add(a.id);
        const cfi = view.getCFI(index, found) as Cfi;
        idAt.delete(a.cfi);
        annotations.set(a.id, { ...a, cfi });
        idAt.set(cfi, a.id);
        void draw({ value: cfi });
        for (const h of handlers['annotation-moved']) h(a.id, cfi);
        return;
      }
    }
    const underline = a.style === 'underline';
    paint(underline ? Overlayer.underline : Overlayer.highlight, {
      color: HIGHLIGHT_COLOURS[a.style],
      ...(underline && { width: 2 }),
    });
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
    const id = idAt.get(value);
    const doc = range.startContainer.ownerDocument;
    if (id && doc) for (const h of handlers['annotation-click']) h(id, onScreen(range, doc));
  });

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
    view.renderer.setStyles?.(readerCss(settings));
    view.style.background = THEMES[settings.theme].background;
  }

  return {
    async open(book, options) {
      if (opened) throw new Error('This reader already has a book open');
      const bytes = book instanceof Uint8Array ? book.slice() : book;
      const file = new File([bytes], 'book.epub', { type: 'application/epub+zip' });
      await view.open(file);
      opened = true;
      // Search parses chapters itself: as they are shown, so its CFIs fit.
      const epub = view.book;
      if (epub.loadText && epub.loadDocument) {
        epub.loadDocument = sanitizedDocumentLoader({
          loadText: epub.loadText.bind(epub),
        });
      }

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
      return {
        toc: (view.book.toc ?? []).map(toTocItem),
        layout: view.isFixedLayout ? 'fixed' : 'reflowable',
      };
    },
    next: () => view.next(),
    prev: () => view.prev(),
    async goTo(target) {
      await view.goTo(target);
    },
    goToFraction: (fraction) => view.goToFraction(fraction),
    applySettings(partial) {
      settings = { ...settings, ...partial };
      applyToRenderer();
    },
    setAnnotations(list) {
      const before = [...annotations.values()];
      annotations.clear();
      idAt.clear();
      for (const a of list) {
        annotations.set(a.id, a);
        idAt.set(a.cfi, a.id);
      }
      if (!opened) return;
      for (const a of before) void draw({ value: a.cfi }, true);
      for (const a of list) void draw({ value: a.cfi });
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
      view.remove();
    },
  };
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
