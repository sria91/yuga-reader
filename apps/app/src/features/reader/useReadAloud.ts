import { speakable, type ReaderController, type SpeechBlock } from '@yuga/reader';
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { SpeechEngine } from '../../platform/types.ts';

export type ReadAloudStatus = 'idle' | 'playing' | 'paused';

/**
 * Reads the book aloud with `engine`, a sentence at a time, the reader
 * highlighting each and turning pages to follow. `rate` applies from the next
 * sentence. Each action stops the run before it: a run checks it is still the
 * latest before every step.
 */
export function useReadAloud(
  reader: RefObject<ReaderController | null>,
  engine: SpeechEngine | null,
  rate: number,
  onError: (message: string) => void,
) {
  const [status, setStatus] = useState<ReadAloudStatus>('idle');
  const run = useRef(0);
  const rateNow = useRef(rate);
  const report = useRef(onError);
  useEffect(() => {
    rateNow.current = rate;
    report.current = onError;
  }, [rate, onError]);

  // Leaving the book stops the voice.
  useEffect(
    () => () => {
      run.current++;
      engine?.stop();
    },
    [engine],
  );

  const play = async (first: (r: ReaderController) => Promise<SpeechBlock | null>) => {
    const r = reader.current;
    if (!r || !engine) return;
    const id = ++run.current;
    const current = () => id === run.current;
    engine.stop();
    setStatus('playing');
    try {
      let block = await first(r);
      while (block && current()) {
        for (const segment of block.segments) {
          if (!current()) return;
          if (segment.mark) r.speech.mark(segment.mark);
          for (const piece of speakable(segment.text)) {
            const finished = await engine.speak(piece, {
              lang: block.lang,
              rate: rateNow.current,
            });
            if (!finished || !current()) return;
          }
        }
        if (!current()) return;
        block = await r.speech.next();
      }
      // The end of the book.
      if (current()) {
        r.speech.stop();
        setStatus('idle');
      }
    } catch (e) {
      if (!current()) return;
      run.current++;
      engine.stop();
      r.speech.stop();
      setStatus('idle');
      report.current(`Could not read aloud: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const halt = () => {
    run.current++;
    engine?.stop();
  };

  return {
    status,
    available: engine !== null,
    /** From the start of the page shown. */
    start: () => void play((r) => r.speech.start()),
    /** From the sentence it was paused in. */
    resume: () => void play((r) => r.speech.resume()),
    pause: () => {
      halt();
      setStatus('paused');
    },
    stop: () => {
      halt();
      reader.current?.speech.stop();
      setStatus('idle');
    },
    next: () => void play((r) => r.speech.next()),
    prev: () => void play((r) => r.speech.prev()),
  };
}
