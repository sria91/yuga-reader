import { describe, expect, it } from 'vitest';
import { sanitizeDocument } from './sanitize.ts';
import { sanitizedDocumentLoader } from './search.ts';

const CHAPTER = `<?xml version="1.0" encoding="UTF-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>T</title></head>
<body><h1>One</h1><script>alert(1)</script><p id="after">External site</p></body></html>`;

describe('sanitizedDocumentLoader', () => {
  it('parses a chapter as the reader shows it', async () => {
    const load = sanitizedDocumentLoader({ loadText: async () => CHAPTER });
    const doc = await load({ href: 'ch1.xhtml', mediaType: 'application/xhtml+xml' });
    const shown = new DOMParser().parseFromString(
      sanitizeDocument(CHAPTER, 'application/xhtml+xml'),
      'application/xhtml+xml',
    );
    expect(doc.querySelector('script')).toBeNull();
    // The paragraph is the body's second element, where the reader has it,
    // not its third, where the raw chapter does.
    const position = (d: Document) => [...d.body.children].indexOf(d.getElementById('after')!);
    expect(position(doc)).toBe(1);
    expect(position(doc)).toBe(position(shown));
  });

  it('leaves what isn’t sanitised as it is', async () => {
    const load = sanitizedDocumentLoader({ loadText: async () => '<a>text</a>' });
    const doc = await load({ href: 'x.xml', mediaType: 'application/xml' });
    expect(doc.documentElement.textContent).toBe('text');
  });
});
