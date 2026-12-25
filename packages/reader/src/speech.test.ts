import { describe, expect, it } from 'vitest';
import { parseSsml, speakable } from './speech.ts';

const ssml = (body: string, lang = 'en') =>
  `<speak xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="${lang}">${body}</speak>`;

describe('parseSsml', () => {
  it('splits a block into its sentences, at the marks', () => {
    const block = parseSsml(
      ssml(
        '<mark name="0"/>Emma Woodhouse,\n  handsome. <mark name="1"/>She was <emphasis>rich</emphasis>.',
      ),
    );
    expect(block).toEqual({
      lang: 'en',
      segments: [
        { mark: '0', text: 'Emma Woodhouse, handsome.' },
        { mark: '1', text: 'She was rich.' },
      ],
    });
  });

  it('keeps text before the first mark, and drops segments without words', () => {
    const block = parseSsml(ssml('Chapter 1 <mark name="0"/> — <mark name="1"/>Begin.', 'fr'));
    expect(block.lang).toBe('fr');
    expect(block.segments).toEqual([
      { mark: null, text: 'Chapter 1' },
      { mark: '1', text: 'Begin.' },
    ]);
  });

  it('gives nothing for broken SSML', () => {
    expect(parseSsml('<speak><mark').segments).toEqual([]);
  });
});

describe('speakable', () => {
  it('leaves short text whole', () => {
    expect(speakable('  A short sentence. ')).toEqual(['A short sentence.']);
  });

  it('splits long text at spaces, and words longer than a piece anywhere', () => {
    expect(speakable('aaa bbb ccc ddd', 8)).toEqual(['aaa bbb', 'ccc ddd']);
    expect(speakable('x'.repeat(20), 8)).toEqual(['xxxxxxxx', 'xxxxxxxx', 'xxxx']);
  });
});
