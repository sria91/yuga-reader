/**
 * Annotations in a book: what the reader draws, and the CFI arithmetic the
 * app needs to order them and to tell which page a bookmark is on.
 */
import { collapse, compare } from '../vendor/foliate-js/epubcfi.js';
import type { Cfi } from './index.ts';

/** How a highlight is drawn: a colour, or an underline. */
export const HIGHLIGHT_STYLES = ['yellow', 'green', 'blue', 'pink', 'underline'] as const;
export type HighlightStyle = (typeof HIGHLIGHT_STYLES)[number];

/** Drawn at 30% opacity, so they read on every theme; the underline is drawn solid. */
export const HIGHLIGHT_COLOURS: Record<HighlightStyle, string> = {
  yellow: '#facc15',
  green: '#4ade80',
  blue: '#60a5fa',
  pink: '#f472b6',
  underline: '#e11d48',
};

/** A highlight for the reader to draw. */
export interface ReaderAnnotation {
  id: string;
  /** A range CFI. */
  cfi: Cfi;
  /** The quoted text: where the CFI no longer finds it, the reader looks for it. */
  text: string;
  style: HighlightStyle;
}

/** Text the reader has selected, with where it is on screen. */
export interface TextSelection {
  cfi: Cfi;
  text: string;
  /** Relative to the reader's container. */
  rect: { left: number; top: number; width: number; height: number };
}

/** Orders CFIs as their positions come in the book. */
export function compareCfi(a: Cfi, b: Cfi): number {
  return compare(a, b);
}

/** Where a range CFI starts: a page's position, to bookmark it. */
export function cfiStart(cfi: Cfi): Cfi {
  return collapse(cfi) as Cfi;
}

/** Whether `cfi` falls within `range`, a range CFI such as a page's. */
export function cfiWithin(cfi: Cfi, range: Cfi): boolean {
  const point = collapse(cfi);
  return compare(collapse(range), point) <= 0 && compare(point, collapse(range, true)) < 0;
}

/** Text as it reads: runs of whitespace as one space, trimmed. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * The first place `doc` reads `quote`, ignoring how whitespace runs, or null.
 * Re-anchors a highlight whose CFI has drifted, as one can when a chapter's
 * markup is sanitised differently than when it was made.
 */
export function findQuote(doc: Document, quote: string): Range | null {
  const wanted = normalizeText(quote);
  if (!wanted || !doc.body) return null;
  // The document's text, whitespace runs as one space, and for each of its
  // characters the text node and offset it came from.
  let text = '';
  const at: [Text, number][] = [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const data = node.data;
    for (let i = 0; i < data.length; i++) {
      const space = /\s/.test(data[i]!);
      if (space && (text === '' || text.endsWith(' '))) continue;
      text += space ? ' ' : data[i];
      at.push([node, i]);
    }
  }
  const start = text.indexOf(wanted);
  if (start < 0) return null;
  const [startNode, startOffset] = at[start]!;
  const [endNode, endOffset] = at[start + wanted.length - 1]!;
  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset + 1);
  return range;
}
