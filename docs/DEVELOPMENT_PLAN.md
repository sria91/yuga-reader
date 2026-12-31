# EPUB Library & Reader — Development and Testing Plan

**Stack:** Tauri 2 · React + TypeScript + Vite · foliate-js · Rust core (`crates/core`, native + WASM) · SQLite (native) / wa-sqlite + OPFS (web) · pnpm monorepo · GitHub Actions

**Targets:** Windows, macOS, Linux, iOS, Android, Web (PWA)

---

## 1. Goals and non-goals

### Goals (v1.0)

- Read, organise and search a personal EPUB library (thousands of books) from one folder, in place (ADR-0003).
- High-quality reading: reflowable and fixed-layout EPUB 2/3, RTL and vertical text, themes, typography controls.
- Annotations: highlights, notes, bookmarks; export to Markdown/JSON.
- Offline-first on every platform; optional account-based sync of progress and annotations.
- Accessibility: screen-reader navigable library, keyboard-only reading, text-to-speech.

### Non-goals (v1.0)

- DRM (Adobe ADEPT / Readium LCP). Revisit after v1.0; LCP would require Readium.
- A storefront or book marketplace.
- PDF reading (foliate-js can be extended later).

---

## 2. Repository layout

```
.
├── apps/
│   ├── app/                 # React + Vite frontend (shared by web and Tauri)
│   │   ├── src/
│   │   │   ├── features/    # library/, reader/, annotations/, settings/, sync/
│   │   │   ├── platform/    # PlatformAdapter: tauri.ts, web.ts
│   │   │   ├── components/  # shadcn/ui based design system
│   │   │   └── state/       # Zustand stores, TanStack Query clients
│   │   └── e2e/             # Playwright tests
│       └── src-tauri/       # Tauri 2 shell, commands, capabilities, mobile projects
├── crates/
│   ├── core/                # Pure Rust: epub parsing, metadata, covers, search, DB access
│   ├── core-wasm/           # wasm-bindgen wrapper over core for the web build
│   └── sync-protocol/       # Shared sync types (phase 2)
├── packages/
│   ├── reader/              # foliate-js wrapper: typed API, events, annotation overlay
│   ├── db/                  # SQL schema + migrations (single source of truth)
│   └── test-corpus/         # EPUB fixtures + golden expectations
├── server/                  # Sync API (phase 2): Axum + Postgres + S3
└── docs/
```

### Key architectural rule: the `PlatformAdapter`

All platform-specific behaviour sits behind one TypeScript interface so the UI never branches on platform.
Adapters expose **primitives only**; library operations (import, listing, reading) are written once on top of
them in `apps/app/src/library`, so native and web cannot drift apart (ADR-0002):

```ts
interface PlatformAdapter {
  info(): Promise<PlatformInfo>;
  core: CoreApi; // yuga-core: Tauri commands (native) or WASM (web)
  db: Database; // @yuga/db query API over rusqlite (native) or wa-sqlite (web), in memory (ADR-0013)
  storage: BookStorage; // cover thumbnails, in the library folder's .yuga-sync (ADR-0013)
  share?(file: ExportFile): Promise<void>; // later phases
  tts?: SpeechEngine; // later phases
}
```

Both implementations must pass the same **contract test suite** (§6.3).

---

## 3. Data model (v1)

| Table                             | Key columns                                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `books`                           | id (UUID), content_hash (SHA-256, or `calibre:<uuid>`, ADR-0006), title, sort_title, language, publisher, published_at, description, cover_path, file_path, file_ref, file_size, file_mtime, missing_at, archived_at, deleted_at, layout (reflowable/fixed), added_at, updated_at |
| `authors`, `book_authors`         | name, sort_name, role                                                                                                                                                                                                                                                             |
| `series`, `book_series`           | name, index                                                                                                                                                                                                                                                                       |
| `tags`, `book_tags`               | name, colour                                                                                                                                                                                                                                                                      |
| `collections`, `collection_books` | name, is_smart, rule_json                                                                                                                                                                                                                                                         |
| `reading_state`                   | book_id, cfi, progress_pct, last_opened_at, status (unread/reading/finished), finished_at, time_read_s                                                                                                                                                                            |
| `reading_sessions`                | id, book_id, day (local date), started_at, ended_at, active_s, start_pct, end_pct (ADR-0011)                                                                                                                                                                                      |
| `annotations`                     | id, book_id, type (highlight/note/bookmark), cfi_range, text, note, colour, created_at, updated_at, deleted_at                                                                                                                                                                    |
| `settings`                        | key, value_json (global + per-book overrides)                                                                                                                                                                                                                                     |
| `books_fts`                       | FTS5 over title, authors, series, tags, description                                                                                                                                                                                                                               |
| `sync_fields`, `sync_dirty`       | entity, key, field, hlc, value_json, pending; triggers mark changed fields in sync_dirty (ADR-0012)                                                                                                                                                                               |

Rules:

- Books are de-duplicated by `content_hash`.
- Soft deletes (`deleted_at`) on synced entities.
- Books are read in place from the library folder. A book no longer found there gets `missing_at` and keeps its reading state and annotations until the same content turns up again.
- Migrations are versioned SQL in `packages/db` and run identically on native and web.
- The database is in memory: the library lives in the library folder, as each device's snapshot `.yuga-sync/<device>/library.json` and its change files, loaded at every start (ADR-0013). The app keeps only folder access and its device id.

---

## 4. Development phases

Each phase ends with a demo build on **all six targets**. A phase is not done until its exit criteria and testing gates pass.

### Phase 0 — Foundations (weeks 1–2)

- Monorepo: pnpm workspaces, Cargo workspace, shared lint/format (ESLint, Prettier, rustfmt, clippy).
- Tauri 2 project initialised for desktop + `tauri ios init` / `tauri android init`.
- Vite web build deployable as a PWA (service worker, manifest).
- `PlatformAdapter` skeleton with stub implementations.
- CI: lint, typecheck, unit tests, and build matrix for all targets (§7).
- Test corpus repository seeded (§6.6).
- ADRs (architecture decision records) in `docs/adr/` for the stack choice, DB strategy and sync approach.

**Exit:** "Hello library" screen runs on desktop, iOS simulator, Android emulator and web from CI-produced artefacts.

### Phase 1 — Core reading MVP (weeks 3–6)

- `crates/core`: EPUB container/OPF parsing, metadata, cover extraction and thumbnailing, content hashing.
- Library folder: pick one folder; a recursive scan (on start, after picking, and on Rescan) adds new books and hides missing ones, which keep their reading position (ADR-0003).
- Library grid/list with cover, title, author, progress.
- `packages/reader`: foliate-js integration — open book, paginate/scroll, TOC navigation, progress, saving and restoring position by CFI.
- Reader settings: font family/size, line height, margins, themes (light/sepia/dark), paginated vs scrolled.

**Exit:** Open any book in the "core" corpus tier on every platform, close the app, reopen at the same position.

### Phase 2 — Library management (weeks 7–9)

- Metadata editing (title, authors, series, tags, cover replacement), kept in the library, not written into the files (ADR-0004).
- Collections (manual and smart rules), sorting, filtering, multi-select bulk actions.
- Full-text library search (FTS5) with instant results.
- Folder watch (for sync files; books are rescanned only by hand), Calibre library import (desktop): books added from `metadata.db` without reading them, and Calibre's details and covers copied by hand (ADR-0006).
- Remove from library and archive, without touching the files; duplicate detection by title and authors (ADR-0005).

**Exit:** a 5,000-book library folder scans and stays responsive (see performance budgets, §6.8).

### Phase 3 — Annotations and reading features (weeks 10–12)

- Highlights (four colours and an underline) with notes, bookmarks; annotation side panel; jump to annotation (ADR-0007).
- In-book full-text search (⌘/Ctrl+F): matches outlined in the book and listed by chapter, searched in chapters as displayed (sanitised), so results land on the shown text.
- Look up and Translate on selected text: the system's dictionary and translator where there is one, else online ones (ADR-0008).
- Text-to-speech: reads aloud a sentence at a time, highlighting each and following it through pages and chapters; the webview's speech, or Android's engine natively (ADR-0009).
- Export annotations (Markdown, JSON), per book or the whole library (ADR-0010).
- Reading statistics from sessions of active reading time: today, week, year, streak, the last 30 days and books finished; per book the time spent and the time left (ADR-0011).

**Exit:** Annotations survive book re-import (matched by content hash) and render at correct ranges across all platforms.

### Phase 4 — Sync (weeks 13–16)

- ~~`server/`: Axum + Postgres; auth (OAuth/passkeys); S3-compatible storage for book files (opt-in).~~ Dropped: sync goes through the library folder the reader already syncs with a cloud drive (OneDrive, Dropbox, Google Drive, iCloud Drive), with no account or server (ADR-0012).
- Local-first sync: change log with hybrid logical clocks; last-writer-wins per field for metadata and reading state; union merge for annotations.
  - Done: the sync model (ADR-0012). Triggers mark each changed field; changes are stamped with an HLC and merged per field on each device; books match across devices by content hash; changes wait for books a device doesn't have. Property tests and a three-device simulation with offline spells and scrambled delivery (`apps/app/src/sync/`).
  - Done: sync through the library folder on desktop and in Chromium. Each device writes numbered files of its own in `.yuga-sync/<device>/`, reads the others' in order and waits at gaps, and compacts its own; "Sync now" in the More menu, and syncing on start, on change, on returning and when the watcher sees another device's file.
  - Done: sync on iOS (security-scoped bookmark, coordinated reads and writes) and Android (Storage Access Framework with write permission; a folder picked before sync is picked again).
- Background sync on mobile (platform plugins), conflict-free progress ("furthest read wins" with user prompt on large jumps).
- Optional: OPDS catalogue browsing, KOReader sync protocol compatibility.

**Exit:** Two devices plus web, offline edits on each, reconnect → identical state; chaos tests pass (§6.5).

### Phase 5 — Hardening and release (weeks 17–20)

- Accessibility audit and fixes (WCAG 2.2 AA for app chrome).
- Performance tuning against budgets; memory profiling on low-end Android.
- Localisation framework (i18next) with at least one RTL UI language.
- Crash reporting (Sentry, opt-in), privacy policy, telemetry off by default.
- Store submission: Mac App Store / notarised DMG, Microsoft Store / MSI, AppImage/Flatpak, App Store, Play Store; web deploy.
- Beta programme (TestFlight, Play internal testing, desktop beta channel).

**Exit:** Release checklist (§9) complete; v1.0 shipped.

---

## 5. Engineering practices

- **Branching:** trunk-based; short-lived feature branches; PRs require green CI and one review.
- **Commits:** Conventional Commits → automated changelog and versioning (changesets).
- **Feature flags:** simple local flag store to merge incomplete features safely.
- **Definition of done** for every feature:
  1. Unit tests for logic; component tests for UI.
  2. Works on web + at least one desktop + one mobile target (verified in CI E2E or manual checklist).
  3. Keyboard accessible and screen-reader labelled.
  4. No performance budget regressions.
  5. Docs/ADR updated if behaviour or architecture changed.
- **Code ownership:** `crates/` (Rust), `packages/reader` (rendering), `apps/app` (UI), `server/` (backend) each have a named owner.

---

## 6. Testing strategy

### 6.1 Test pyramid

| Layer              | Tooling                                                                                          | Scope                                              | Runs                             |
| ------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------------- | -------------------------------- |
| Rust unit          | `cargo test`, `proptest`                                                                         | Parsing, metadata, hashing, DB queries, sync merge | Every PR                         |
| Rust fuzz          | `cargo-fuzz`                                                                                     | EPUB/ZIP/XML parsers against malformed input       | Nightly                          |
| TS unit            | Vitest                                                                                           | Stores, utils, CFI helpers, adapters               | Every PR                         |
| Component          | Vitest + Testing Library                                                                         | Library grid, reader controls, dialogs             | Every PR                         |
| Reader integration | Vitest browser mode / Playwright component                                                       | foliate-js wrapper against corpus                  | Every PR (core tier)             |
| Contract           | Shared suite run against both adapters                                                           | `PlatformAdapter`, DB migrations                   | Every PR                         |
| E2E web            | Playwright (Chromium, WebKit, Firefox)                                                           | User journeys                                      | Every PR                         |
| E2E desktop        | WebdriverIO + `tauri-driver` (Windows, Linux); Playwright against the macOS build where possible | User journeys on real shells                       | Every PR (Linux), nightly (all)  |
| E2E mobile         | Appium / Maestro on iOS simulator and Android emulator                                           | Import, read, annotate, sync                       | Nightly + release                |
| Visual regression  | Playwright screenshots                                                                           | Reader rendering per platform/theme                | Nightly                          |
| Performance        | Custom benchmarks, Lighthouse CI, `criterion`                                                    | Budgets (§6.8)                                     | Nightly + release                |
| Accessibility      | axe-core (Playwright), manual VoiceOver/TalkBack/NVDA                                            | App chrome + reader                                | Every PR (axe), release (manual) |
| Security           | `cargo audit`, `cargo deny`, `pnpm audit`, CodeQL, Tauri capability review                       | Dependencies, IPC surface                          | Every PR + weekly                |

Coverage targets: ≥ 85 % for `crates/core` and `packages/reader`; ≥ 70 % for UI. Coverage is tracked, but PRs are not blocked on it alone.

### 6.2 Key user journeys (E2E)

1. First launch → choose a folder of 3 books → see them in the library with covers.
2. Open book → change theme and font → page forward 20 pages → quit → relaunch → same position and settings.
3. Highlight passage → add note → find it in the annotation panel → export to Markdown.
4. Search library by author; search inside a book; jump to result.
5. Create a smart collection (“unread, tag = sci-fi”) → it updates when a book is tagged.
6. Remove a book from the library → it stays out through a rescan → restore it from Show: Removed; its file is never touched (ADR-0005).
7. Sign in on two clients → progress and annotations propagate (phase 4).
8. Offline reading on mobile (airplane mode) → reconnect → sync completes.

### 6.3 Platform contract tests

One test suite, parameterised by adapter, run against:

- `web` adapter in headless Chromium/WebKit (wa-sqlite + OPFS).
- `tauri` adapter via a Tauri test harness (`tauri::test` mock runtime for Rust commands, plus E2E for the IPC boundary).

It covers import, storage round-trip, DB CRUD, migrations from every previous schema version, FTS queries, and large-file handling (> 200 MB EPUB).

### 6.4 Reader rendering tests

- For each corpus book: open, read the TOC, navigate to every chapter, and check for no JS errors and a non-empty rendered layout.
- **CFI round-trip:** navigate to N random locations → record CFI → reload → assert same text at viewport start.
- **Annotation anchoring:** highlights created on one platform/font size render over the same text on another.
- **Visual snapshots:** fixed set of pages × {light, dark, sepia} × {paginated, scrolled} × {WebKit, Chromium/WebView2, Android WebView}. Diffs reviewed manually; thresholds tuned per engine.

### 6.5 Sync testing (phase 4)

- Property-based tests (`proptest`) of the merge function: commutativity, idempotence, convergence across random operation interleavings.
- Multi-client simulation harness: N simulated clients, random offline periods, clock skew, duplicated/reordered/dropped messages → assert convergence.
- Folder simulation: devices exchanging files through a simulated cloud drive that delivers late, out of order and half-written, with compaction → assert convergence.

### 6.6 EPUB test corpus (`packages/test-corpus`)

Only redistributable books (public domain, CC-licensed, or synthetic).

| Tier              | Contents                                                                                                  | Runs                |
| ----------------- | --------------------------------------------------------------------------------------------------------- | ------------------- |
| Core (~30 books)  | EPUB 2, EPUB 3, nested TOC, footnotes/popups, images, SVG, tables, MathML, embedded fonts                 | Every PR            |
| i18n              | Arabic/Hebrew (RTL), Japanese vertical (`writing-mode`), CJK, Devanagari                                  | Every PR            |
| Fixed layout      | Comics, children's books, pre-paginated spreads                                                           | Nightly             |
| Edge cases        | Missing metadata, broken OPF, invalid XHTML, huge chapters, 500 MB file, zero-length spine, duplicate IDs | Nightly             |
| Hostile           | Zip bombs, path traversal (`../`), external resource fetches, scripted content                            | Every PR (security) |
| Real-world sample | Standard Ebooks and Project Gutenberg sample (~500 books)                                                 | Weekly              |

Sources: W3C EPUB 3 test suite (epubtest.org), IDPF samples, Standard Ebooks, Project Gutenberg, synthetic generators. Each book has a `*.expected.json` (title, authors, chapter count, TOC depth, language, layout).

### 6.7 Security testing

- EPUB content is untrusted. Render in a sandboxed iframe; scripts disabled by default; block network requests from book content (CSP); test that each hostile-corpus case is neutralised.
- Tauri capabilities: minimal permissions per window; test that the reader webview cannot call privileged commands.
- Parsers: ZIP entry size/ratio limits, path normalisation, XML entity expansion disabled. Fuzz nightly.
- Server (phase 4): OWASP ASVS L1 checklist, auth tests, rate limiting, dependency scanning, secrets scanning.

### 6.8 Performance budgets

| Metric                            | Budget                                     | Measured on    |
| --------------------------------- | ------------------------------------------ | -------------- |
| Cold start to interactive library | < 1.5 s desktop, < 2.5 s mid-range Android | Release builds |
| Open book to first page           | < 800 ms (typical 1–5 MB book)             | All targets    |
| Page turn                         | < 50 ms, no dropped frames                 | Mobile         |
| Import throughput                 | ≥ 20 books/s desktop (metadata + cover)    | Desktop        |
| Library scroll, 5,000 books       | 60 fps, virtualised                        | All            |
| Library search                    | < 100 ms over 10,000 books                 | All            |
| Memory while reading              | < 250 MB on Android                        | Low-end device |
| Installer size                    | < 20 MB desktop, < 30 MB mobile            | Release builds |
| Web initial JS                    | < 300 KB gzip (reader code split)          | Lighthouse CI  |

Regressions > 10 % fail the nightly run and open an issue.

### 6.9 Accessibility testing

- Automated axe-core checks in every Playwright E2E run.
- Manual release passes with VoiceOver (macOS/iOS), TalkBack (Android), NVDA (Windows), Orca (Linux).
- Reader: keyboard navigation, focus management, announced page changes, honours system text size and reduced-motion, contrast for all themes.

### 6.10 Device matrix

| Platform                 | CI (automated)            | Manual release check                   |
| ------------------------ | ------------------------- | -------------------------------------- |
| Windows 10/11 (WebView2) | GitHub Windows runner     | Physical laptop                        |
| macOS 14+ (WebKit)       | GitHub macOS runner       | Apple silicon Mac                      |
| Linux (WebKitGTK)        | Ubuntu runner             | Fedora + Ubuntu, X11 and Wayland       |
| iOS 17+                  | Simulator (iPhone + iPad) | Physical iPhone, iPad                  |
| Android 9+ (API 28)      | Emulator API 28 + 35      | Low-end (2 GB RAM) + flagship + tablet |
| Web                      | Chromium, Firefox, WebKit | Safari iOS, Chrome Android             |

Optional: a device cloud (BrowserStack/Firebase Test Lab) for wider coverage before release.

---

## 7. CI/CD pipeline (GitHub Actions)

**On every PR**

1. Lint/format/typecheck (ESLint, tsc, clippy, rustfmt).
2. Unit + component + contract tests (Rust + TS).
3. Core + i18n corpus reader tests.
4. Web E2E (Playwright, 3 engines) + axe.
5. Linux desktop E2E (tauri-driver).
6. Build smoke for all six targets (cached Rust builds via `sccache`/`Swatinem/rust-cache`).
7. Security: `cargo deny`, `pnpm audit`, CodeQL.

**Nightly**

- Full corpus, fuzzing (time-boxed), visual regression, Windows/macOS desktop E2E, mobile E2E on emulators/simulators, performance benchmarks.

**Release (tag `v*`)**

- `tauri-action` builds signed artefacts: notarised macOS DMG, signed MSI/MSIX, AppImage/deb/Flatpak, IPA (App Store Connect), AAB (Play Console).
- Web deploy to staging → smoke → production.
- Auto-updater manifest (Tauri updater plugin) for direct-download desktop builds.
- Changelog from changesets.

**Environments:** `dev` (local), `staging` (sync server + web preview per PR), `production`.

---

## 8. Risk register

| Risk                                                           | Impact            | Mitigation                                                      | Check by |
| -------------------------------------------------------------- | ----------------- | --------------------------------------------------------------- | -------- |
| WebView rendering differences across platforms                 | Broken layouts    | Visual regression per engine; corpus tests in CI                | Phase 1  |
| Tauri mobile plugin gaps (file import, share, background sync) | Blocked features  | Prototype every native plugin in Phase 0–1                      | Phase 1  |
| OPFS/wa-sqlite limits on Safari                                | Web data loss     | Persistence permission request, export/backup, storage tests    | Phase 1  |
| Annotation anchor drift after re-render                        | Lost highlights   | CFI + text-quote fallback anchoring; cross-platform tests       | Phase 3  |
| Sync conflicts / data loss                                     | User trust        | Property tests, simulation harness, compaction keeps all values | Phase 4  |
| Malicious EPUBs                                                | Security incident | Sandbox, CSP, fuzzing, hostile corpus                           | Ongoing  |
| App store review (iOS file handling, privacy labels)           | Release delay     | Early TestFlight, privacy manifest from Phase 0                 | Phase 5  |
| Large libraries degrade performance                            | Poor UX           | Virtualisation, budgets enforced nightly                        | Phase 2  |

---

## 9. Release readiness checklist (v1.0)

- [ ] All phase exit criteria met.
- [ ] Zero open P0/P1 bugs; P2s triaged.
- [ ] Performance budgets green on release builds for 3 consecutive nightlies.
- [ ] Manual accessibility pass on all platforms.
- [ ] Security review of Tauri capabilities, CSP and server.
- [ ] Data migration tested from every beta schema version.
- [ ] Backup/export and restore verified.
- [ ] Store listings, privacy labels, licences (foliate-js MIT, fonts) verified.
- [ ] Beta feedback addressed; crash-free sessions ≥ 99.5 % over 2 weeks of beta.

---

## 10. Immediate next steps

1. Scaffold the monorepo (Phase 0) and get CI building all six targets.
2. Collect the core and i18n corpus tiers with expected-metadata files.
3. Spike: foliate-js inside Tauri on iOS and Android — check pagination, touch gestures and CFI restore.
4. Spike: wa-sqlite + OPFS sharing the `packages/db` migrations with native SQLite.
5. Write ADR-001 (stack), ADR-002 (storage), ADR-003 (sync model).
