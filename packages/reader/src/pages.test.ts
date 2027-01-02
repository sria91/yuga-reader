import { describe, expect, it } from 'vitest';
import { findPage, pageName, usefulLabels } from './pages.ts';

const labels = ['Cover', 'i', 'ii', '1', '2', '3'];

describe('page labels', () => {
  it('names a page as printed, or by its number', () => {
    expect(pageName(2, labels)).toBe('i');
    expect(pageName(4, labels)).toBe('1');
    expect(pageName(4, null)).toBe('4');
    expect(pageName(9, labels)).toBe('9');
  });

  it('finds a page by its printed name first, then by its number', () => {
    expect(findPage('II', 6, labels)).toBe(3);
    expect(findPage(' 1 ', 6, labels)).toBe(4);
    expect(findPage('cover', 6, labels)).toBe(1);
    // No page is printed "6": the sixth page.
    expect(findPage('6', 6, labels)).toBe(6);
    expect(findPage('7', 6, labels)).toBeNull();
    expect(findPage('xiv', 6, labels)).toBeNull();
    expect(findPage('3', 6, null)).toBe(3);
    expect(findPage('', 6, labels)).toBeNull();
  });

  it('keeps labels only when they differ from counting', () => {
    expect(usefulLabels(['1', '2', '3'], 3)).toBeNull();
    expect(usefulLabels(['i', '1', '2'], 3)).toEqual(['i', '1', '2']);
    expect(usefulLabels(['i', '1'], 3)).toBeNull();
    expect(usefulLabels(null, 3)).toBeNull();
  });
});
