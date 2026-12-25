import { describe, expect, it } from 'vitest';
import { interfaceLanguage, onlineLookUpUrl, onlineTranslateUrl } from './textServices.ts';

describe('online text services', () => {
  it('uses the interface language’s primary subtag, else English', () => {
    expect(interfaceLanguage('en-GB')).toBe('en');
    expect(interfaceLanguage('pt_BR')).toBe('pt');
    expect(interfaceLanguage('FR')).toBe('fr');
    expect(interfaceLanguage('')).toBe('en');
    expect(interfaceLanguage('x.evil.com/')).toBe('en');
  });

  it('keeps the text one query value', () => {
    expect(onlineLookUpUrl(' well-to-do & rich ', 'en')).toBe(
      'https://en.wiktionary.org/w/index.php?search=well-to-do%20%26%20rich',
    );
    const url = new URL(onlineTranslateUrl('Où est #la gare?', 'de'));
    expect(url.origin).toBe('https://translate.google.com');
    expect(url.searchParams.get('text')).toBe('Où est #la gare?');
    expect(url.searchParams.get('tl')).toBe('de');
    expect(url.searchParams.get('sl')).toBe('auto');
  });
});
