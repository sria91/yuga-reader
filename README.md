# Yuga Reader

A multiplatform EPUB and PDF library manager and e-reader for Windows, macOS, Linux, iOS, Android and the web.

- **Plan:** [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md)
- **Decisions:** [docs/adr/](docs/adr/)

## Stack

Tauri 2 · React + TypeScript + Vite · Tailwind CSS · foliate-js · Rust core (native + WASM) ·
SQLite (rusqlite) / wa-sqlite + OPFS · pnpm workspaces · Cargo workspace

## Layout

```
apps/app/            React frontend (web PWA + Tauri UI)
apps/app/src-tauri/  Tauri 2 shell (desktop + mobile)
crates/core/         Rust library logic (EPUB and PDF parsing, hashing, search)
crates/core-wasm/    WASM bindings of core for the web build
packages/core-wasm/  Generated JS package of those bindings (`pnpm build:wasm`)
packages/reader/     foliate-js wrapper and reader API
packages/db/         SQL schema and migrations (shared by native and web)
packages/test-corpus/ EPUB and PDF fixtures for tests
server/              Sync server (Phase 4)
```

## Prerequisites

- Node 24+ and pnpm (`npm i -g pnpm`, or prefix commands with `npx pnpm`)
- Rust stable (installed automatically from `rust-toolchain.toml`)
- `wasm-bindgen-cli` matching the crate version, for the web build:
  `cargo install wasm-bindgen-cli --version 0.2.130 --locked`
- [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS
- Mobile: Xcode (iOS) and Android Studio with the NDK (Android)

## Common commands

```bash
pnpm install
pnpm dev               # web app at http://localhost:1420
pnpm dev:desktop       # desktop app (Tauri)
pnpm test              # JS unit tests + cargo test
pnpm test:e2e          # Playwright (run `pnpm --filter @yuga/app exec playwright install` once)
pnpm lint && pnpm typecheck
cargo clippy --workspace --all-targets
```

## Mobile

The generated projects live in `apps/app/src-tauri/gen/android` and `gen/apple` and are committed.

**Android:** Android SDK, NDK 30 (`sdkmanager "ndk;30.0.16248370"`) and JDK 17+.

```bash
export NDK_HOME="$ANDROID_HOME/ndk/30.0.16248370"
pnpm --filter @yuga/app tauri android dev          # emulator or USB device
pnpm --filter @yuga/app tauri android build --debug --apk
```

**iOS:** Xcode with the iOS platform installed (`xcodebuild -downloadPlatform iOS`), plus
`brew install xcodegen cocoapods`. Device builds need `APPLE_DEVELOPMENT_TEAM` set.

```bash
pnpm --filter @yuga/app tauri ios dev              # simulator
pnpm --filter @yuga/app tauri ios build --debug --target aarch64-sim
```
