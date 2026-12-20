-- 0001_init: core library schema (docs/DEVELOPMENT_PLAN.md §3).
-- Runs unchanged on native SQLite and wa-sqlite. Keep to the shared SQLite subset.

PRAGMA foreign_keys = ON;

CREATE TABLE books (
  id            TEXT PRIMARY KEY,               -- UUID v7
  content_hash  TEXT NOT NULL UNIQUE,           -- SHA-256 hex of the EPUB bytes
  title         TEXT NOT NULL,
  sort_title    TEXT NOT NULL,
  language      TEXT,
  publisher     TEXT,
  published_at  TEXT,
  description   TEXT,
  cover_path    TEXT,
  file_path     TEXT NOT NULL,
  file_size     INTEGER NOT NULL,
  layout        TEXT NOT NULL DEFAULT 'reflowable' CHECK (layout IN ('reflowable', 'fixed')),
  added_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at    TEXT
);

CREATE TABLE authors (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  sort_name  TEXT NOT NULL,
  UNIQUE (name)
);

CREATE TABLE book_authors (
  book_id    TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  author_id  TEXT NOT NULL REFERENCES authors (id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'aut',       -- MARC relator code
  position   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (book_id, author_id, role)
);

CREATE TABLE series (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE
);

CREATE TABLE book_series (
  book_id    TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  series_id  TEXT NOT NULL REFERENCES series (id) ON DELETE CASCADE,
  idx        REAL,
  PRIMARY KEY (book_id, series_id)
);

CREATE TABLE tags (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL UNIQUE,
  colour  TEXT
);

CREATE TABLE book_tags (
  book_id  TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  tag_id   TEXT NOT NULL REFERENCES tags (id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);

CREATE TABLE collections (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  is_smart   INTEGER NOT NULL DEFAULT 0 CHECK (is_smart IN (0, 1)),
  rule_json  TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at TEXT
);

CREATE TABLE collection_books (
  collection_id  TEXT NOT NULL REFERENCES collections (id) ON DELETE CASCADE,
  book_id        TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  position       INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (collection_id, book_id)
);

CREATE TABLE reading_state (
  book_id         TEXT PRIMARY KEY REFERENCES books (id) ON DELETE CASCADE,
  cfi             TEXT,
  progress_pct    REAL NOT NULL DEFAULT 0 CHECK (progress_pct BETWEEN 0 AND 100),
  status          TEXT NOT NULL DEFAULT 'unread' CHECK (status IN ('unread', 'reading', 'finished')),
  time_read_s     INTEGER NOT NULL DEFAULT 0,
  last_opened_at  TEXT,
  updated_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE annotations (
  id          TEXT PRIMARY KEY,
  book_id     TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  type        TEXT NOT NULL CHECK (type IN ('highlight', 'note', 'bookmark')),
  cfi_range   TEXT NOT NULL,
  text        TEXT,                              -- quoted text: fallback anchor if CFI drifts
  note        TEXT,
  colour      TEXT,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  deleted_at  TEXT
);
CREATE INDEX annotations_book ON annotations (book_id) WHERE deleted_at IS NULL;

CREATE TABLE settings (
  scope       TEXT NOT NULL DEFAULT 'global',    -- 'global' or a book id
  key         TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  PRIMARY KEY (scope, key)
);

-- Library search. Kept in sync by application code (simpler than triggers across join tables).
CREATE VIRTUAL TABLE books_fts USING fts5 (
  book_id UNINDEXED,
  title,
  authors,
  series,
  tags,
  description,
  tokenize = 'unicode61 remove_diacritics 2'
);
