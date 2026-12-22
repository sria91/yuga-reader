import { describe, expect, it } from 'vitest';
import { BOOK_CSP, sanitizeDocument } from './sanitize.ts';

const xhtml = (body: string, head = '<title>t</title>') =>
  `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops"><head>${head}</head><body>${body}</body></html>`;

const parse = (text: string, type: DOMParserSupportedType = 'application/xhtml+xml') =>
  new DOMParser().parseFromString(text, type);

describe('sanitizeDocument', () => {
  it('injects the CSP as the first element of <head>', () => {
    const doc = parse(sanitizeDocument(xhtml('<p>Hi</p>'), 'application/xhtml+xml'));
    const first = doc.querySelector('head')!.firstElementChild!;
    expect(first.localName).toBe('meta');
    expect(first.getAttribute('http-equiv')).toBe('Content-Security-Policy');
    expect(first.getAttribute('content')).toBe(BOOK_CSP);
    expect(BOOK_CSP).toContain("default-src 'none'");
    expect(BOOK_CSP).not.toMatch(/script-src|https?:/);
  });

  it('creates <head> when the document has none', () => {
    const text = '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>x</p></body></html>';
    const doc = parse(sanitizeDocument(text, 'application/xhtml+xml'));
    expect(doc.querySelector('head > meta[http-equiv]')).not.toBeNull();
    expect(doc.querySelector('head')!.namespaceURI).toBe('http://www.w3.org/1999/xhtml');
  });

  it('removes scripts, handlers and javascript: URLs, keeps content', () => {
    const out = sanitizeDocument(
      xhtml(
        `<p onclick="steal()" class="x">Text <a href=" JaVa&#x09;script:alert(1)">bad</a> <a href="ch2.xhtml#f1">good</a></p>
         <script>parent.document.title = 'pwned'</script>
         <img src="blob:abc" onerror="steal()"/>
         <form action="javascript:steal()"><button formaction="javascript:x()">b</button></form>`,
        '<title>t</title><script src="evil.js"></script><base href="https://evil.example/"/><meta http-equiv="refresh" content="0;url=https://evil.example"/>',
      ),
      'application/xhtml+xml',
    );
    const doc = parse(out);
    expect(doc.querySelectorAll('script, base, meta[http-equiv="refresh"]')).toHaveLength(0);
    expect(out).not.toMatch(/onclick|onerror|javascript:/i);
    expect(doc.querySelector('p')!.getAttribute('class')).toBe('x');
    expect(doc.querySelector('p')!.textContent).toContain('Text');
    expect(doc.querySelectorAll('a')[1]!.getAttribute('href')).toBe('ch2.xhtml#f1');
    expect(doc.querySelector('img')!.getAttribute('src')).toBe('blob:abc');
  });

  it('sanitises HTML documents too', () => {
    const out = sanitizeDocument(
      '<!DOCTYPE html><html><head></head><body onload="x()"><script>x()</script><p>ok</p></body></html>',
      'text/html',
    );
    const doc = parse(out, 'text/html');
    expect(doc.querySelector('script')).toBeNull();
    expect(doc.body.hasAttribute('onload')).toBe(false);
    expect(doc.querySelector('meta[http-equiv="Content-Security-Policy"]')).not.toBeNull();
  });

  it('strips scripts and handlers from SVG, including xlink:href', () => {
    const out = sanitizeDocument(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="x()">
         <script>x()</script><a xlink:href="javascript:x()"><rect width="1" height="1"/></a>
       </svg>`,
      'image/svg+xml',
    );
    expect(out).not.toMatch(/<script|onload|javascript:/i);
    expect(out).toContain('<rect');
  });

  it('fails closed on documents that do not parse', () => {
    const out = sanitizeDocument(
      '<html><body><p>unclosed<script>x()</script>',
      'application/xhtml+xml',
    );
    expect(out).not.toContain('script');
    expect(out).toContain('Content-Security-Policy');
    expect(parse(out).querySelector('body')!.childNodes).toHaveLength(0);
  });
});
