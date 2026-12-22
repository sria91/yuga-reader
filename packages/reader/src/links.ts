/**
 * Links in a book are untrusted. Only web pages and email addresses may leave
 * the reader; other schemes (`file:`, `intent:`, `tel:`, custom app schemes,
 * `javascript:`, `data:`) could reach local files or other apps.
 */
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The normalised URL if `href` may be opened outside the reader, otherwise null. */
export function safeExternalUrl(href: string): string | null {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return null;
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
  // Credentials in a link (https://bank.example@evil.example) only serve to mislead.
  if (url.username || url.password) return null;
  if (url.protocol !== 'mailto:' && !url.hostname) return null;
  return url.href;
}
