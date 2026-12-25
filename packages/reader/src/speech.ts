/**
 * Reading aloud: the text of a block (a paragraph, a heading) as sentences,
 * each with the mark that highlights it. foliate-js's TTS module gives a
 * block as SSML with a `<mark>` before each sentence; speech engines in
 * browsers don't take SSML, so the app speaks it a sentence at a time.
 */

export const SPEECH_COLOUR = '#38bdf8';

export interface SpeechSegment {
  /** Pass to `speech.mark` as the segment starts; null for text before the first mark. */
  mark: string | null;
  text: string;
}

export interface SpeechBlock {
  /** The block's language (BCP 47), if the book says. */
  lang: string | null;
  segments: SpeechSegment[];
}

const SSML = 'http://www.w3.org/2001/10/synthesis';
const XML = 'http://www.w3.org/XML/1998/namespace';

/** A block's SSML as segments, split at its marks; segments without words are dropped. */
export function parseSsml(ssml: string): SpeechBlock {
  const doc = new DOMParser().parseFromString(ssml, 'application/xml');
  const root = doc.documentElement;
  if (root.localName === 'parsererror' || root.getElementsByTagName('parsererror').length)
    return { lang: null, segments: [] };
  const segments: SpeechSegment[] = [];
  let current: SpeechSegment = { mark: null, text: '' };
  const walk = (node: Node) => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
        current.text += child.textContent ?? '';
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as Element;
        if (el.localName === 'mark' && (el.namespaceURI === SSML || !el.namespaceURI)) {
          segments.push(current);
          current = { mark: el.getAttribute('name'), text: '' };
        } else {
          // A block-level break between runs of text.
          if (el.localName === 'break') current.text += ' ';
          walk(el);
        }
      }
    }
  };
  walk(root);
  segments.push(current);
  return {
    lang: root.getAttributeNS(XML, 'lang') || root.getAttribute('xml:lang') || null,
    segments: segments
      .map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() }))
      .filter((s) => /[\p{L}\p{N}]/u.test(s.text)),
  };
}

/**
 * Text in pieces of at most `max` characters, split at spaces where it can:
 * engines cut long utterances short (Chrome after about 15 seconds; Android
 * refuses over 4,000 characters).
 */
export function speakable(text: string, max = 600): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const space = rest.lastIndexOf(' ', max);
    const cut = space > max / 2 ? space : max;
    pieces.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}
