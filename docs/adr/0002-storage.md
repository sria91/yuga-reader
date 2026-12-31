# ADR-0002: Storage and the PlatformAdapter boundary

- **Status:** Accepted; book files in app storage (`books/`) superseded by ADR-0003; the database and covers in app storage superseded by ADR-0013
- **Date:** 2026-12-21

## Context

ADR-0001 chose SQLite on native and wa-sqlite + OPFS on the web, with one schema in `@yuga/db`.
Phase 1 needs import, a library list and reading position on all six targets, so we had to decide
where the library logic and SQL live, and which concrete engines and VFS to use.

## Decision

- **Thin adapters, shared logic.** `PlatformAdapter` exposes primitives: `core` (yuga-core),
  `db` (the `Database` interface in `@yuga/db`: `select`, `execute`, atomic `batch`) and `storage`
  (book files and covers). Import and library queries are TypeScript in `apps/app/src/library`,
  written once. The plan's earlier sketch had `importBooks` on each adapter; that would mean two
  implementations of the same SQL.
- **Native database: rusqlite** (bundled SQLite, FTS5 included) behind three Tauri commands, one
  connection behind a mutex. Not sqlx or `tauri-plugin-sql`: their connection pools cannot run
  a multi-statement transaction across separate IPC calls, and we need atomic imports. We
  don't need async database access.
- **Web database: `@journeyapps/wa-sqlite`** (the PowerSync-maintained fork) with
  `OPFSCoopSyncVFS` in a dedicated worker. The upstream `wa-sqlite` npm build has no FTS5.
  `OPFSAnyContextVFS`, the VFS that works on the main thread, has very slow writes. The worker
  also owns OPFS book storage, because sync access handles only exist in workers.
- **Migrations** are applied by one TypeScript runner (`migrate()`) on both platforms. Each
  migration and its `schema_migrations` row commit in one transaction.
- **Binary data over IPC** goes as raw bodies (`invoke(cmd, Uint8Array)`), not JSON. The database
  carries no blobs; book files and covers live in storage under `books/` and `covers/`, with
  paths checked against a strict pattern on both sides.
- **Build-time adapter choice.** `__NATIVE__` (set by Vite when the Tauri CLI builds) picks the
  adapter, so native bundles ship no WASM and native CI needs no WASM toolchain.

## Consequences

- Every SQL statement must work on both engines: positional `?` only, and only strings, numbers
  or null as values. The `Database` contract suite (`@yuga/db/testing`) encodes these rules. It
  runs on Node's SQLite in unit tests; the real engines are covered by Rust tests (native) and
  Playwright (web).
- Import sends the whole book over IPC twice on native (inspect, then cover). Fine for typical
  1–5 MB books. Revisit for the 200 MB case in §6.3 with a path-based Rust import command.
- WebKit refuses OPFS in ephemeral/private contexts. The app shows a clear error there; WebKit
  E2E tests run in a persistent profile. A memory-only fallback for private windows could come
  later.
- The JS `js` and `e2e-web` CI jobs now need Rust, the wasm32 target and `wasm-bindgen-cli`
  pinned to the crate version.
