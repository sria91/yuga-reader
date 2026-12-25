import { describe, expect, it } from 'vitest';
import { cfiStart, cfiWithin, compareCfi, findQuote, normalizeText } from './annotations.ts';
import type { Cfi } from './index.ts';

const cfi = (s: string) => s as Cfi;

describe('CFIs', () => {
  it('orders positions as they come in the book', () => {
    const list = ['epubcfi(/6/8!/4/2/1:5)', 'epubcfi(/6/4!/4/10/1:0)', 'epubcfi(/6/4!/4/2/1:9)'];
    expect([...list].map(cfi).sort(compareCfi)).toEqual([
      'epubcfi(/6/4!/4/2/1:9)',
      'epubcfi(/6/4!/4/10/1:0)',
      'epubcfi(/6/8!/4/2/1:5)',
    ]);
  });

  it('takes a page’s start from its range', () => {
    expect(cfiStart(cfi('epubcfi(/6/4!/4,/2/1:0,/8/1:20)'))).toBe('epubcfi(/6/4!/4/2/1:0)');
  });

  it('tells whether a position is on a page', () => {
    const page = cfi('epubcfi(/6/4!/4,/2/1:0,/8/1:20)');
    expect(cfiWithin(cfi('epubcfi(/6/4!/4/2/1:0)'), page)).toBe(true);
    expect(cfiWithin(cfi('epubcfi(/6/4!/4/6/1:3)'), page)).toBe(true);
    expect(cfiWithin(cfi('epubcfi(/6/4!/4/8/1:20)'), page)).toBe(false);
    expect(cfiWithin(cfi('epubcfi(/6/6!/4/2/1:0)'), page)).toBe(false);
  });
});

describe('findQuote', () => {
  const doc = new DOMParser().parseFromString(
    `<html><body><p>It is a truth universally</p>
       <p>acknowledged, that a <em>single</em>   man</p></body></html>`,
    'text/html',
  );

  it('finds a quote across elements, however its whitespace runs', () => {
    const range = findQuote(doc, 'universally acknowledged, that a single  man');
    expect(normalizeText(range!.toString())).toBe('universally acknowledged, that a single man');
  });

  it('finds nothing for text the document lacks', () => {
    expect(findQuote(doc, 'a married man')).toBeNull();
    expect(findQuote(doc, '   ')).toBeNull();
  });
});
