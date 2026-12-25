import type { Annotation } from '../../library/annotations.ts';

/**
 * Annotations as the reader shows them: the highlights of one passage (same
 * CFI: a colour, another, an underline) together, in book order. A bookmark
 * is a group of its own.
 */
export function byPassage(list: Annotation[]): Annotation[][] {
  const groups: Annotation[][] = [];
  const highlights = new Map<string, Annotation[]>();
  for (const a of list) {
    if (a.kind !== 'highlight') {
      groups.push([a]);
      continue;
    }
    const group = highlights.get(a.cfi);
    if (group) group.push(a);
    else {
      const fresh = [a];
      highlights.set(a.cfi, fresh);
      groups.push(fresh);
    }
  }
  return groups;
}
