# ADR-0009: Reading aloud a sentence at a time, with each platform's speech engine

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Phase 3 adds text-to-speech. The plan named the Web Speech API, with a native plugin on mobile
if quality required it. Two facts shaped the design:

- Android's webview has no Web Speech API at all. WKWebView (macOS, iOS), WebView2 (Windows)
  and the browsers have one; WebKitGTK only with a speech backend.
- Browsers' speech engines don't take SSML, so they can't report where in a passage they are.
  foliate-js's TTS module gives each block (paragraph, heading) as SSML with a `<mark>` before
  each word or sentence.

## Decision

- **A sentence at a time.** The reader asks foliate-js for a block at sentence granularity and
  splits its SSML at the marks (`parseSsml`). The app speaks one sentence, waits for the
  engine to finish, then marks and speaks the next. Marking a sentence highlights it, in its
  own colour, and turns to its page if it isn't on the one shown. At the end of a chapter it
  goes on into the next. Sentences over 600 characters are split at spaces, as engines cut
  long utterances short.
- **The webview's engine, except on Android**, where `tauri-plugin-text-services` speaks with
  the system's `TextToSpeech`. Each `speak` answers once the sentence is spoken or stopped.
- **Controls:** a Read aloud button in the footer starts from the top of the page shown and
  shows a bar with previous and next paragraph, pause and resume, speed, and stop. Pausing
  keeps the sentence highlighted; resuming starts that sentence again. The speed (0.5–2×) is
  saved with the reading settings.
- The book's language, or a block's, picks the voice: the system's default for it.

## Consequences

- Reading stops when the reader closes. It doesn't go on with the screen off or the app in
  the background, and has no lock-screen or media-key controls; those need native audio
  sessions, left for later.
- Between sentences there is a short pause while the next one starts.
- The voice is the system's; choosing one in the app is left for later.
