/**
 * PDF covers: a PDF has no cover image, so its first page is drawn as one, in
 * the background after a scan and after the library opens. One book at a
 * time, each tried once a session: a PDF pdf.js can't draw keeps the
 * placeholder.
 */
import type { PlatformAdapter } from '../platform/types.ts';
import type { Library } from './library.ts';

/** Draws a PDF's first page as an image (`renderPdfCover` from @yuga/reader). */
export type DrawPage = (bytes: Uint8Array) => Promise<Blob>;

const drawPage: DrawPage = async (bytes) => (await import('@yuga/reader')).renderPdfCover(bytes);

interface Pass {
  tried: Set<string>;
  running: Promise<void>;
  again: boolean;
  listeners: Set<() => void>;
}
const passes = new WeakMap<PlatformAdapter, Pass>();
function passFor(platform: PlatformAdapter): Pass {
  let pass = passes.get(platform);
  if (!pass)
    passes.set(
      platform,
      (pass = { tried: new Set(), running: Promise.resolve(), again: false, listeners: new Set() }),
    );
  return pass;
}

/** Tells `listener` each time a cover has been drawn (to show it). */
export function onPdfCover(platform: PlatformAdapter, listener: () => void): () => void {
  const { listeners } = passFor(platform);
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * Draws the covers of PDF books that have none, in the background. Called
 * while a pass runs, the pass looks again when it ends. Resolves when done.
 */
export function drawPdfCoversLater(
  platform: PlatformAdapter,
  library: Library,
  draw: DrawPage = drawPage,
): Promise<void> {
  const pass = passFor(platform);
  pass.again = true;
  pass.running = pass.running.then(async () => {
    while (pass.again) {
      pass.again = false;
      await drawAll(pass, library, draw);
    }
  });
  return pass.running;
}

async function drawAll(pass: Pass, library: Library, draw: DrawPage) {
  let ids: string[];
  try {
    ids = await library.pdfsWithoutCover();
  } catch {
    return;
  }
  for (const id of ids) {
    if (pass.tried.has(id)) continue;
    pass.tried.add(id);
    try {
      const image = new Uint8Array(
        await (await draw(await library.readBookBytes(id))).arrayBuffer(),
      );
      if (await library.setDrawnCover(id, image)) for (const l of pass.listeners) l();
    } catch {
      // Unreadable, or not a PDF pdf.js can draw: the placeholder stays.
    }
    // Let the app breathe between books.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}
