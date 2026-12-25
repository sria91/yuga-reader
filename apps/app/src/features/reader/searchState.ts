import type { SearchMatch } from '@yuga/reader';

/** Shown at most: a common word can match tens of thousands of times. */
export const SHOWN_RESULTS = 500;

export interface SearchState {
  query: string;
  /** Searching, with how much of the book is done (0–1); null when finished. */
  progress: number | null;
  groups: { chapter: string; matches: SearchMatch[] }[];
  count: number;
}

export const noSearch: SearchState = { query: '', progress: null, groups: [], count: 0 };

type Group = SearchState['groups'][number];

/** The groups cut to the first SHOWN_RESULTS matches. */
export function firstResults(groups: Group[]): Group[] {
  const shown: Group[] = [];
  let left = SHOWN_RESULTS;
  for (const g of groups) {
    if (left <= 0) break;
    const matches = g.matches.slice(0, left);
    left -= matches.length;
    shown.push({ ...g, matches });
  }
  return shown;
}
