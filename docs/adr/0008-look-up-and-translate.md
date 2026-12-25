# ADR-0008: Look up and Translate use the system's services, else online ones

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Phase 3 adds dictionary lookup and translation of text selected in a book. Every platform but
Windows, Linux and the web has a dictionary or translator of its own, and some work offline.
Shipping a dictionary in the app would add size and licensing work for each language, and
there is no free translator to ship.

The book's text is the reader's own: it shouldn't leave the device unless they ask.

## Decision

- **The selection toolbar gains Look up and Translate.** Look up is offered for up to 100
  characters, which covers a word or a phrase; Translate is offered for up to 5,000.
- **The system's service where there is one**, through `tauri-plugin-text-services`:
  - macOS: Look up opens the Dictionary app (`dict://`). macOS's translator is only offered
    inside Apple's own text views, so Translate goes online.
  - iOS: the system definition sheet (`UIReferenceLibraryViewController`), and its Translate
    sheet on iOS 17.4 and later.
  - Android: Look up offers the dictionary apps among those that take selected text
    (`ACTION_PROCESS_TEXT`), from a chooser if there are several. Apps that take selected
    text without defining it are left out: search, reading aloud (TalkBack's Select to Speak)
    and translators. Translate goes to a known translator app (Google Translate, Microsoft
    Translator, DeepL, Yandex, Papago), else to another app for `ACTION_TRANSLATE` but not
    the Google app's, which only searches the web for the text.
- **Else online, in the browser:** Wiktionary in the interface language for Look up, and Google
  Translate into the interface language for Translate. This covers Windows, Linux, the web,
  macOS's Translate, and Android phones without a dictionary or translator app.
- **Only on the reader's request.** Text goes to an online service only when they choose the
  button, and the address the browser opens shows where.

## Consequences

- No dictionaries or translation models in the app; quality and languages are the system's.
- The online fallbacks need a network, and the sites see the selected text.
- The system's own Look Up and Translate in the webview's context menu still work where the
  platform has them; the toolbar is for every platform alike.
