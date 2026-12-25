import { describe, expect, it } from 'vitest';
import { pickVoice } from './webSpeech.ts';

const voice = (lang: string, name: string, localService = true, isDefault = false) =>
  ({ lang, name, localService, default: isDefault, voiceURI: name }) as SpeechSynthesisVoice;

describe('pickVoice', () => {
  const voices = [
    voice('en-US', 'Online US', false),
    voice('en-US', 'US'),
    voice('en_GB', 'GB'),
    voice('fr-FR', 'French'),
  ];

  it('prefers the exact language, then the language, then local voices', () => {
    expect(pickVoice(voices, 'en-GB')?.name).toBe('GB');
    expect(pickVoice(voices, 'en')?.name).toBe('US');
    expect(pickVoice(voices, 'en-AU')?.name).toBe('US');
    expect(pickVoice(voices, 'fr')?.name).toBe('French');
  });

  it('finds none for a language without voices', () => {
    expect(pickVoice(voices, 'ja')).toBeUndefined();
  });
});
