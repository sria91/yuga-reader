/**
 * PDF books for foliate-js (ADR-0015), in place of its upstream `pdf.js` module:
 * the same book shape — pages as the sections of a pre-paginated book, shown by
 * `fixed-layout.js` — with these differences:
 *
 * - pdf.js comes from `pdfjs-dist`, its data files as assets (`pdfAssets.js`);
 * - each page document gets the books' strict CSP (`sanitize.ts`): no scripts,
 *   no network. pdf.js never runs a PDF's JavaScript either: scripting is off;
 * - the text layer is made once per page and only updated on zoom, so ranges
 *   in it (highlights, the selection, the sentence read aloud) stay valid;
 * - `createDocument` gives search the same text layer, so its CFIs are those
 *   of what is shown;
 * - `setPageColors` shows pages in a theme's colours ("Darken pages"), by
 *   pdf.js's own high-contrast filter, as CSS over the drawn page: pdf.js
 *   applies it with the canvas `filter`, which WebKit lacks. It recolours the
 *   whole page, pictures too, from dark to light;
 * - one page at a time, never two side by side.
 *
 * A page `i` is foliate's section `i`: its CFIs are `epubcfi(/6/{2(i+1)}!…)`
 * into the text layer.
 */
import {
  AnnotationLayer,
  getDocument,
  GlobalWorkerOptions,
  TextLayer,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type PageViewport,
} from 'pdfjs-dist';
import { layersCss, pdfAsset, workerUrl } from './pdfAssets.js';
import { usefulLabels } from './pages.ts';
import { BOOK_CSP } from './sanitize.ts';

GlobalWorkerOptions.workerSrc = workerUrl;

/** Text and background for a page drawn in a theme's colours. */
export interface PageColors {
  background: string;
  foreground: string;
}

class CMaps {
  async fetch({ name }: { name: string }) {
    return { cMapData: await pdfAsset('cmaps', `${name}.bcmap`), isCompressed: true };
  }
}
class StandardFonts {
  fetch({ filename }: { filename: string }) {
    return pdfAsset('fonts', filename);
  }
}
class Decoders {
  fetch({ filename }: { filename: string }) {
    return pdfAsset('wasm', filename);
  }
}

function openPdf(bytes: Uint8Array): Promise<PDFDocumentProxy> {
  return getDocument({
    data: bytes,
    CMapReaderFactory: CMaps,
    StandardFontDataFactory: StandardFonts,
    WasmFactory: Decoders,
    useWorkerFetch: false,
    isEvalSupported: false,
    enableXfa: false,
  } as Parameters<typeof getDocument>[0]).promise;
}

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/** A page's document before it is drawn: canvas, text layer and links, in that order. */
function pageHtml(viewport: PageViewport): string {
  return `<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${escapeAttr(BOOK_CSP)}">
<meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
<style>
html, body { margin: 0; padding: 0; }
/* https://github.com/mozilla/pdf.js/commit/bd05b255fabfc313b194bfe9a17ccded4d90fb5a */
:root {
  --user-unit: 1;
  --total-scale-factor: calc(var(--scale-factor) * var(--user-unit));
  --scale-round-x: 1px;
  --scale-round-y: 1px;
}
#canvas canvas { display: block; }
${layersCss}
</style>
<div id="canvas"></div>
<div class="textLayer"></div>
<div class="annotationLayer"></div>
`;
}

/** sRGB to linear light, as pdf.js's high-contrast filter starts. */
const LINEAR = Array.from({ length: 256 }, (_, i) => {
  const x = i / 255;
  return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
}).join(' ');

const rgbOf = (hex: string) => {
  const n = Number.parseInt(hex.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255] as const;
};

/**
 * Shows a page in `colors`, or as printed (null): pdf.js's high-contrast
 * filter (its DOMFilterFactory.addHCMFilter), as a CSS filter on the page.
 * Dark ink becomes the foreground, paper the background.
 */
function showColors(doc: Document, colors: PageColors | null) {
  const box = doc.querySelector<HTMLElement>('#canvas');
  doc.querySelector('#darken')?.remove();
  if (!box) return;
  if (!colors) {
    box.style.filter = '';
    return;
  }
  const fg = rgbOf(colors.foreground);
  const bg = rgbOf(colors.background);
  const steps = (c: 0 | 1 | 2) =>
    Array.from({ length: 6 }, (_, i) => (fg[c] + (i / 5) * (bg[c] - fg[c])) / 255).join(' ');
  const funcs = (tables: [string, string, string]) =>
    (['R', 'G', 'B'] as const)
      .map((c, i) => `<feFunc${c} type="discrete" tableValues="${tables[i]}"/>`)
      .join('');
  doc.body.insertAdjacentHTML(
    'beforeend',
    `<svg id="darken" width="0" height="0" style="position:absolute" aria-hidden="true">
      <filter id="darken-filter" color-interpolation-filters="sRGB">
        <feComponentTransfer>${funcs([LINEAR, LINEAR, LINEAR])}</feComponentTransfer>
        <feColorMatrix type="matrix" values="0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0.2126 0.7152 0.0722 0 0 0 0 0 1 0"/>
        <feComponentTransfer>${funcs([steps(0), steps(1), steps(2)])}</feComponentTransfer>
      </filter>
    </svg>`,
  );
  box.style.filter = 'url(#darken-filter)';
}

/** Links inside the book become hrefs foliate-js follows; others, links out. */
const linkService = {
  externalLinkEnabled: true,
  getDestinationHash: (dest: unknown) => JSON.stringify(dest),
  getAnchorUrl: (hash: string) => hash,
  addLinkAttributes: (link: HTMLAnchorElement, url: string) => {
    link.href = url;
  },
  goToDestination: () => {},
  goToPage: () => {},
  executeNamedAction: () => {},
  executeSetOCGState: () => {},
  eventBus: { dispatch: () => {} },
};

/** pdf.js's marker after the text, which keeps selections from jumping (its text_layer_builder). */
function endOfContent(container: Element) {
  const end = container.ownerDocument.createElement('div');
  end.className = 'endOfContent';
  container.append(end);
  container.addEventListener('pointerdown', () => container.classList.add('selecting'));
  container.addEventListener('pointerup', () => container.classList.remove('selecting'));
}

/** pdf.js measures text in canvases it adds to the app's document: out of sight. */
function hideMeasuringCanvases() {
  for (const canvas of document.querySelectorAll<HTMLElement>('.hiddenCanvasElement'))
    Object.assign(canvas.style, {
      position: 'absolute',
      top: '0',
      left: '0',
      width: '0',
      height: '0',
      display: 'none',
    });
}

interface ShownPage {
  page: PDFPageProxy;
  doc: Document;
  zoom: number;
  text: TextLayer | null;
  links: AnnotationLayer | null;
  /** The zoom last drawn, to skip drawing the same again. */
  drawn: string;
  /** The colours it is shown in. */
  colors: PageColors | null;
  queue: Promise<void>;
}

/**
 * A PDF as a foliate-js book. Give the bytes themselves where you can: WebKit
 * keeps a large Blob in a file, and may then fail to read it back ("The I/O
 * read operation failed"). pdf.js takes the bytes over.
 */
export async function makePDF(file: Blob | Uint8Array) {
  const pdf = await openPdf(
    file instanceof Uint8Array ? file : new Uint8Array(await file.arrayBuffer()),
  );
  let colors: PageColors | null = null;
  const shown = new Set<ShownPage>();
  const pages = new WeakMap<Document, ShownPage>();
  const urls: string[] = [];

  async function draw(state: ShownPage) {
    const { page, doc, zoom } = state;
    if (!doc.defaultView) {
      shown.delete(state);
      return;
    }
    const key = `${zoom} ${devicePixelRatio}`;
    if (key === state.drawn) return;
    state.drawn = key;
    const scale = zoom * devicePixelRatio;
    const root = doc.documentElement;
    root.style.transform = `scale(${1 / devicePixelRatio})`;
    root.style.transformOrigin = 'top left';
    root.style.setProperty('--scale-factor', String(scale));
    const viewport = page.getViewport({ scale });

    // The canvas must be in the app's document, where pdf.js loads the fonts.
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    await page.render({
      canvas,
      canvasContext: canvas.getContext('2d')!,
      viewport,
    } as Parameters<PDFPageProxy['render']>[0]).promise;
    doc.querySelector('#canvas')?.replaceChildren(doc.adoptNode(canvas));
    if (state.colors !== colors) {
      showColors(doc, colors);
      state.colors = colors;
    }

    if (!state.text) {
      const container = doc.querySelector('.textLayer')!;
      state.text = new TextLayer({
        textContentSource: page.streamTextContent(),
        container: container as HTMLElement,
        viewport,
      });
      await state.text.render();
      endOfContent(container);
      state.links = new AnnotationLayer({
        div: doc.querySelector('.annotationLayer') as HTMLDivElement,
        page,
        viewport,
        linkService,
        annotationStorage: pdf.annotationStorage,
      } as unknown as ConstructorParameters<typeof AnnotationLayer>[0]);
      await state.links.render({
        annotations: await page.getAnnotations(),
        renderForms: false,
        enableScripting: false,
      } as unknown as Parameters<AnnotationLayer['render']>[0]);
    } else {
      state.text.update({ viewport });
      state.links?.update({ viewport } as Parameters<AnnotationLayer['update']>[0]);
    }
    hideMeasuringCanvases();
  }

  /** Draws `state` after any drawing before it: one at a time, never over each other. */
  function redraw(state: ShownPage) {
    state.queue = state.queue.then(() => draw(state)).catch((e) => console.error(e));
    return state.queue;
  }

  const loaded = new Map<
    number,
    { src: string; onZoom: (z: { doc: Document; scale: number }) => Promise<void> }
  >();
  async function load(index: number) {
    const cached = loaded.get(index);
    if (cached) return cached;
    const page = await pdf.getPage(index + 1);
    const src = URL.createObjectURL(
      new Blob([pageHtml(page.getViewport({ scale: 1 }))], { type: 'text/html' }),
    );
    urls.push(src);
    const onZoom = ({ doc, scale }: { doc: Document; scale: number }) => {
      let state = pages.get(doc);
      if (!state) {
        state = {
          page,
          doc,
          zoom: scale,
          text: null,
          links: null,
          drawn: '',
          colors: null,
          queue: Promise.resolve(),
        };
        pages.set(doc, state);
        shown.add(state);
      }
      state.zoom = scale;
      return redraw(state);
    };
    const result = { src, onZoom };
    loaded.set(index, result);
    return result;
  }

  /** A page's text layer on its own, as shown: for search. */
  async function createDocument(index: number): Promise<Document> {
    const page = await pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    const doc = new DOMParser().parseFromString(pageHtml(viewport), 'text/html');
    const container = doc.querySelector('.textLayer') as HTMLElement;
    await new TextLayer({
      textContentSource: await page.getTextContent(),
      container,
      viewport,
    }).render();
    endOfContent(container);
    hideMeasuringCanvases();
    return doc;
  }

  /** The page a destination is on: a TOC href or a link's. */
  async function pageOf(href: string): Promise<number | null> {
    try {
      const parsed: unknown = JSON.parse(href);
      const dest = typeof parsed === 'string' ? await pdf.getDestination(parsed) : parsed;
      if (!Array.isArray(dest) || dest[0] == null) return null;
      const target: unknown = dest[0];
      if (typeof target === 'number') return target >= 0 && target < pdf.numPages ? target : null;
      return await pdf.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
    } catch {
      return null;
    }
  }

  interface OutlineItem {
    title: string;
    dest: unknown;
    items: OutlineItem[];
  }
  const tocItem = (
    item: OutlineItem,
  ): { label: string; href: string; subitems: unknown[] | null } => ({
    label: item.title,
    href: JSON.stringify(item.dest ?? null),
    subitems: item.items.length ? item.items.map(tocItem) : null,
  });

  const { info, metadata } = (await pdf.getMetadata().catch(() => null)) ?? {};
  const infoText = (key: string) => {
    const value = (info as Record<string, unknown> | undefined)?.[key];
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const xmp = (key: string) => {
    const value: unknown = metadata?.get(key);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  };
  const outline = ((await pdf.getOutline().catch(() => null)) ?? []) as OutlineItem[];
  const pageLabels = usefulLabels(await pdf.getPageLabels().catch(() => null), pdf.numPages);

  return {
    rendition: { layout: 'pre-paginated', spread: 'none' },
    metadata: {
      title: xmp('dc:title') ?? infoText('Title'),
      author: xmp('dc:creator') ?? infoText('Author'),
      description: xmp('dc:description') ?? infoText('Subject'),
      language: xmp('dc:language') ?? infoText('Lang'),
    },
    toc: outline.map(tocItem),
    sections: Array.from({ length: pdf.numPages }, (_, index) => ({
      id: index,
      size: 1000,
      load: () => load(index),
      createDocument: () => createDocument(index),
    })),
    isExternal: (uri: string) => /^\w+:/i.test(uri),
    async resolveHref(href: string) {
      return { index: (await pageOf(href)) ?? 0 };
    },
    async splitTOCHref(href: string) {
      return [(await pageOf(href)) ?? 0, null];
    },
    getTOCFragment: (doc: Document) => doc.documentElement,
    /** The pages' printed numbers, if they differ from counting from 1. */
    pageLabels,
    /** Whether any of the first pages has text: false for a scan. */
    async hasText() {
      for (let n = 1; n <= Math.min(pdf.numPages, 20); n++) {
        const { items } = await (await pdf.getPage(n)).getTextContent();
        if (items.some((item) => 'str' in item && item.str.trim())) return true;
      }
      return false;
    },
    /** Shows the pages in `next`'s colours, or as printed (null). */
    setPageColors(next: PageColors | null) {
      if (next?.background === colors?.background && next?.foreground === colors?.foreground)
        return;
      colors = next;
      for (const state of shown) {
        if (!state.doc.defaultView) {
          shown.delete(state);
          continue;
        }
        showColors(state.doc, colors);
        state.colors = colors;
      }
    },
    destroy() {
      for (const url of urls) URL.revokeObjectURL(url);
      shown.clear();
      void pdf.destroy();
    },
  };
}

/**
 * Page 1 as a JPEG, at most `maxHeight` pixels high: the book's cover in the
 * library. Rejects if the PDF can't be read.
 */
export async function renderPdfCover(bytes: Uint8Array, maxHeight = 600): Promise<Blob> {
  const pdf = await openPdf(bytes.slice());
  try {
    const page = await pdf.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(4, maxHeight / natural.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    await page.render({
      canvas,
      canvasContext: canvas.getContext('2d')!,
      viewport,
    } as Parameters<PDFPageProxy['render']>[0]).promise;
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('No cover'))),
        'image/jpeg',
        0.85,
      ),
    );
  } finally {
    void pdf.destroy();
  }
}
