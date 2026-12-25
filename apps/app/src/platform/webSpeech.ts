import type { SpeechEngine } from './types.ts';

/** The voice for `lang` ("en-GB", "fr"): an exact match first, then the language's; local ones first. */
export function pickVoice(
  voices: readonly SpeechSynthesisVoice[],
  lang: string,
): SpeechSynthesisVoice | undefined {
  const tag = lang.replace('_', '-').toLowerCase();
  const primary = tag.split('-')[0]!;
  const norm = (v: SpeechSynthesisVoice) => v.lang.replace('_', '-').toLowerCase();
  const ranked = [...voices].sort(
    (a, b) =>
      Number(b.localService) - Number(a.localService) || Number(b.default) - Number(a.default),
  );
  return (
    ranked.find((v) => norm(v) === tag) ?? ranked.find((v) => norm(v).split('-')[0] === primary)
  );
}

/**
 * Reading aloud with the Web Speech API, or null where the webview has none
 * (Android's; WebKitGTK without a speech backend).
 */
export function webSpeechEngine(): SpeechEngine | null {
  const synth = globalThis.speechSynthesis;
  if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return null;
  // Held until spoken: Chrome drops events of an utterance nothing refers to.
  const live = new Set<SpeechSynthesisUtterance>();
  return {
    speak(text, { lang, rate }) {
      return new Promise<boolean>((resolve, reject) => {
        const utterance = new SpeechSynthesisUtterance(text);
        if (lang) {
          utterance.lang = lang;
          const voice = pickVoice(synth.getVoices(), lang);
          if (voice) utterance.voice = voice;
        }
        utterance.rate = rate;
        utterance.onend = () => {
          live.delete(utterance);
          resolve(true);
        };
        utterance.onerror = (e) => {
          live.delete(utterance);
          if (e.error === 'interrupted' || e.error === 'canceled') resolve(false);
          else reject(new Error(`Speech failed (${e.error})`));
        };
        live.add(utterance);
        synth.speak(utterance);
      });
    },
    stop() {
      synth.cancel();
    },
  };
}
