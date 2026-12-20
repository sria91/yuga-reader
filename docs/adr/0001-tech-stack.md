# ADR-0001: Tech stack

- **Status:** Accepted
- **Date:** 2026-12-20

## Context

We need one EPUB library and reader app for Windows, macOS, Linux, iOS, Android and the web.
The hardest problem is EPUB rendering (reflow, pagination, fixed layout, RTL/vertical text,
CFI-based positions). The only mature cross-platform engines are web-based, so every serious
cross-platform reader renders books in a WebView.

## Decision

- **Shell:** Tauri 2 (desktop + mobile from one codebase, small binaries, system WebView).
- **UI:** React + TypeScript + Vite, Tailwind CSS. The same frontend ships as the web PWA.
- **Rendering:** foliate-js, wrapped by `@yuga/reader`.
- **Core logic:** Rust crate `yuga-core`, used natively by Tauri and via WASM (`yuga-core-wasm`) on the web.
- **Storage:** SQLite on native; wa-sqlite + OPFS on web; one schema in `@yuga/db`.
- **Platform differences:** isolated behind the `PlatformAdapter` interface.

## Alternatives considered

- **Flutter:** no native EPUB engine; would embed a WebView anyway; heavy web output.
- **React Native / Expo:** weak desktop (no Linux); reader still a WebView.
- **Compose Multiplatform + Readium:** best native feel and LCP DRM, but immature web target and three Readium codebases.
- **Electron + Capacitor:** two shells, large desktop builds.
- **.NET MAUI:** no web or Linux target.

## Consequences

- Rendering differs between WebKit, WebView2 and Android WebView → visual regression tests per engine.
- Tauri mobile is younger than desktop → spike native plugins (file import, share, background sync) early.
- DRM (Readium LCP) is out of scope; adopting it later would mean revisiting this decision.
- TypeScript is pinned to 6.0 because typescript-eslint does not yet support TypeScript 7.
