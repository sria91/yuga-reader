// The app type-checks this file without the reader package's own includes, so the
// vendored module's declaration has to be referenced from here.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./vendor.d.ts" />
import type { FoliateLocation, FoliateTocItem, FoliateView } from './foliate.d.ts';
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

  const handlers: Handlers = { relocate: new Set(), error: new Set(), 'external-link': new Set() };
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
    for (const h of handlers.relocate)
      h({ cfi: loc.cfi as Cfi, fraction: loc.fraction ?? 0, ...(tocItem && { tocItem }) });
  });

  // Keys pressed after clicking into the book go to its iframe, never reaching
  // the app's shortcuts. Re-dispatch them on the app's window; if the app
  // handles one (preventDefault), cancel the original too.
  const host = container.ownerDocument.defaultView ?? window;
  view.addEventListener('load', (e) => {
    const { doc } = (e as CustomEvent<{ doc: Document }>).detail;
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
