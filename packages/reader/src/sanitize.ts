/**
 * Book content is untrusted (docs/DEVELOPMENT_PLAN.md §6.7). foliate-js renders
 * chapters in iframes sandboxed with `allow-same-origin allow-scripts` (a
 * WebKit workaround), which on its own would let a book's scripts reach the
 * app. Every chapter document therefore passes through `sanitizeDocument`
 * before it becomes a blob URL:
 *
 * 1. A strict CSP is injected: no scripts, no network, only blob:/data:
 *    subresources (which the book's own files are turned into).
 * 2. As a second layer, script elements, event-handler attributes,
 *    `javascript:` URLs, `<base>` and `<meta http-equiv>` are removed.
 *
 * Anything that fails to parse is replaced by an empty document (fail closed).
 */

export const BOOK_CSP = [
  "default-src 'none'",
  'img-src blob: data:',
  "style-src blob: data: 'unsafe-inline'",
  'font-src blob: data:',
  'media-src blob: data:',
].join('; ');

const XHTML_NS = 'http://www.w3.org/1999/xhtml';

export const SANITIZED_TYPES = ['application/xhtml+xml', 'text/html', 'image/svg+xml'] as const;
export type SanitizedType = (typeof SANITIZED_TYPES)[number];

export function isSanitizedType(type: string): type is SanitizedType {
  return (SANITIZED_TYPES as readonly string[]).includes(type);
}

const URL_ATTRIBUTES = ['href', 'src', 'action', 'formaction', 'data', 'poster', 'xlink:href'];

function isScriptUrl(value: string): boolean {
  // Browsers ignore ASCII whitespace and control characters inside the scheme.
  // eslint-disable-next-line no-control-regex
  return /^javascript:/i.test(value.replace(/[\u0000-\u0020]/g, ''));
}

export function sanitizeDocument(text: string, type: SanitizedType): string {
  const doc = new DOMParser().parseFromString(text, type);
  if (!doc.documentElement || doc.querySelector('parsererror')) return emptyDocument(type);

  for (const el of Array.from(doc.querySelectorAll('script, base, meta[http-equiv]'))) el.remove();
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith('on') || (URL_ATTRIBUTES.includes(name) && isScriptUrl(attr.value))) {
        el.removeAttributeNode(attr);
      }
    }
  }

  if (type !== 'image/svg+xml') {
    const html = doc.documentElement;
    const ns = html.namespaceURI ?? XHTML_NS;
    let head = Array.from(html.children).find((c) => c.localName === 'head');
    if (!head) {
      head = doc.createElementNS(ns, 'head');
      html.prepend(head);
    }
    const meta = doc.createElementNS(ns, 'meta');
    meta.setAttribute('http-equiv', 'Content-Security-Policy');
    meta.setAttribute('content', BOOK_CSP);
    head.prepend(meta);
  }

  return new XMLSerializer().serializeToString(doc);
}

function emptyDocument(type: SanitizedType): string {
  if (type === 'image/svg+xml') return '<svg xmlns="http://www.w3.org/2000/svg"/>';
  return `<html xmlns="${XHTML_NS}"><head><meta http-equiv="Content-Security-Policy" content="${BOOK_CSP}"/></head><body></body></html>`;
}
