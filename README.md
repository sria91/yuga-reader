# Yuga Reader

A multiplatform EPUB library manager and e-reader for Windows, macOS, Linux, iOS, Android and the web.

- **Plan:** [docs/DEVELOPMENT_PLAN.md](docs/DEVELOPMENT_PLAN.md)
- **Decisions:** [docs/adr/](docs/adr/)

## Stack

Tauri 2 · React + TypeScript + Vite · Tailwind CSS · foliate-js · Rust core (native + WASM) ·
SQLite / wa-sqlite + OPFS · pnpm workspaces · Cargo workspace

## Layout

```
apps/app/            React frontend (web PWA + Tauri UI)
apps/app/src-tauri/  Tauri 2 shell (desktop + mobile)
crates/core/         Rust library logic (EPUB parsing, hashing, search)
crates/core-wasm/    WASM bindings of core for the web build
packages/reader/     foliate-js wrapper and reader API
packages/db/         SQL schema and migrations (shared by native and web)
packages/test-corpus/ EPUB fixtures for tests
server/              Sync server (Phase 4)
```

## Prerequisites

- Node 24+ and pnpm (`npm i -g pnpm`, or prefix commands with `npx pnpm`)
- Rust stable (installed automatically from `rust-toolchain.toml`)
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

Mobile (first time):

```bash
pnpm --filter @yuga/app tauri android init
pnpm --filter @yuga/app tauri ios init
pnpm --filter @yuga/app tauri android dev
pnpm --filter @yuga/app tauri ios dev
```
