/**
 * Search within a book. foliate-js does the matching; this keeps what it
 * finds where the reader shows it, and describes the results.
 */
import type { Cfi } from './index.ts';
import { isSanitizedType, sanitizeDocument } from './sanitize.ts';

/** Matches are outlined in this colour, unlike any highlight's. */
export const SEARCH_COLOUR = '#f59e0b';

export interface SearchOptions {
  /** Distinguish upper and lower case. Off by default. */
  matchCase?: boolean;
  /** Match whole words only. Off by default. */
  wholeWords?: boolean;
}

export interface SearchMatch {
  cfi: Cfi;
  /** The match with some text either side of it. */
  excerpt: { pre: string; match: string; post: string };
}

/** What a search has found so far: how far it has got, then each chapter's matches. */
export type SearchUpdate =
  | { kind: 'progress'; fraction: number }
  | { kind: 'matches'; chapter: string; matches: SearchMatch[] };

interface ChapterSource {
  loadText(href: string): Promise<string>;
}

/**
 * Parses a chapter as the reader shows it: sanitised (src/sanitize.ts).
 * foliate-js parses chapters itself to search them, from their raw text, and
 * a CFI counts elements. Where sanitising removes some (a `<script>` in the
 * body), matches found in the raw chapter would point past their text.
 */
export function sanitizedDocumentLoader(book: ChapterSource) {
  const parser = new DOMParser();
  return async (item: { href: string; mediaType: string }): Promise<Document> => {
    const text = await book.loadText(item.href);
    const type = item.mediaType;
    const shown = isSanitizedType(type) ? sanitizeDocument(text, type) : text;
    return parser.parseFromString(shown, type as DOMParserSupportedType);
  };
}
