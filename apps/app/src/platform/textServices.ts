/**
 * Online stand-ins for the system's dictionary and translator, where a
 * platform has none (Windows, Linux, the web, an Android phone without a
 * translator app). They get the selected text, so only on a user's request.
 */

/** The interface language's primary subtag ("en" from "en-GB"), or "en". */
export function interfaceLanguage(language = globalThis.navigator?.language ?? 'en'): string {
  const primary = language.split(/[-_]/)[0]?.toLowerCase() ?? '';
  return /^[a-z]{2,3}$/.test(primary) ? primary : 'en';
}

/** Wiktionary in the interface language: it defines words of every language. */
export function onlineLookUpUrl(text: string, language = interfaceLanguage()): string {
  return `https://${language}.wiktionary.org/w/index.php?search=${encodeURIComponent(text.trim())}`;
}

/** Google Translate, from the language it detects into the interface language. */
export function onlineTranslateUrl(text: string, language = interfaceLanguage()): string {
  const params = new URLSearchParams({
    sl: 'auto',
    tl: language,
    text: text.trim(),
    op: 'translate',
  });
  return `https://translate.google.com/?${params}`;
}
