-- 0005_sync: what sync needs to know (docs/adr/0012-sync.md).
--
-- Sync works on fields: a book's title, an annotation's note, whether a book is in a
-- collection. Each field's latest value carries a hybrid logical clock (HLC) time, and the
-- latest time wins on every device, whatever order changes arrive in.
--
-- sync_fields   the synced state: every field this device has changed or been sent, with
--               its value (JSON) and HLC. Keys are the same on every device: books by
--               content hash, annotations, collections and sessions by id.
--   pending     1 while the value is this device's own and not yet sent.
-- sync_dirty    fields changed here since sync last looked, by local key (a book's id,
--               not its hash). Filled by the triggers below; sync turns each into a new
--               sync_fields value with an HLC time and clears it.
-- sync_mute     while it has a row, the triggers record nothing. Writes that aren't the
--               reader's own changes put a row in for their transaction: a scan adding
--               books, and sync writing what other devices changed.
-- sync_waiting  synced fields for books this device doesn't have yet. They are written
--               into the library when the book turns up.
-- sync_meta     this device's id, the clock, and where it is in the server's log.
--
-- reading_state.furthest_cfi, furthest_pct  the furthest point reached in the book. Unlike
--               the position, it only moves forward (until the book is marked unread), so
--               reading an earlier chapter on one device doesn't lose the place on another.

ALTER TABLE reading_state ADD COLUMN furthest_cfi TEXT;
ALTER TABLE reading_state ADD COLUMN furthest_pct REAL NOT NULL DEFAULT 0
  CHECK (furthest_pct BETWEEN 0 AND 100);
UPDATE reading_state SET furthest_cfi = cfi, furthest_pct = progress_pct;

CREATE TABLE sync_fields (
  entity      TEXT NOT NULL,
  key         TEXT NOT NULL,
  field       TEXT NOT NULL,
  hlc         TEXT NOT NULL,
  value_json  TEXT NOT NULL,
  pending     INTEGER NOT NULL DEFAULT 0 CHECK (pending IN (0, 1)),
  PRIMARY KEY (entity, key, field)
);
CREATE INDEX sync_fields_pending ON sync_fields (hlc) WHERE pending = 1;

CREATE TABLE sync_dirty (
  entity      TEXT NOT NULL,
  local_key   TEXT NOT NULL,
  field       TEXT NOT NULL,
  changed_at  INTEGER NOT NULL,                  -- Unix time in ms
  PRIMARY KEY (entity, local_key, field)
);

CREATE TABLE sync_mute (muted INTEGER PRIMARY KEY);

CREATE TABLE sync_waiting (
  entity  TEXT NOT NULL,
  key     TEXT NOT NULL,
  PRIMARY KEY (entity, key)
);

CREATE TABLE sync_meta (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

-- Each trigger records which synced fields a write changed. The time is the write's,
-- so a change made offline keeps its place when it is sent later. (An upsert, not
-- INSERT OR REPLACE: a statement's own conflict policy overrides its triggers'.)

CREATE TRIGGER sync_books_update AFTER UPDATE ON books
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'book', NEW.id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'title' AS f WHERE NEW.title IS NOT OLD.title
    UNION ALL SELECT 'description' WHERE NEW.description IS NOT OLD.description
    UNION ALL SELECT 'publisher' WHERE NEW.publisher IS NOT OLD.publisher
    UNION ALL SELECT 'archived' WHERE NEW.archived_at IS NOT OLD.archived_at
    UNION ALL SELECT 'removed' WHERE NEW.deleted_at IS NOT OLD.deleted_at
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_authors_insert AFTER INSERT ON book_authors
WHEN NEW.role = 'aut' AND NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', NEW.book_id, 'authors', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_authors_delete AFTER DELETE ON book_authors
WHEN OLD.role = 'aut' AND NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', OLD.book_id, 'authors', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_series_insert AFTER INSERT ON book_series
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', NEW.book_id, 'series', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_series_delete AFTER DELETE ON book_series
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', OLD.book_id, 'series', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_tags_insert AFTER INSERT ON book_tags
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', NEW.book_id, 'tags', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_book_tags_delete AFTER DELETE ON book_tags
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES
    ('book', OLD.book_id, 'tags', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_reading_state_insert AFTER INSERT ON reading_state
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'reading', NEW.book_id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'position' AS f UNION ALL SELECT 'status' UNION ALL SELECT 'opened'
    UNION ALL SELECT 'furthest'
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_reading_state_update AFTER UPDATE ON reading_state
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'reading', NEW.book_id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'position' AS f
      WHERE NEW.cfi IS NOT OLD.cfi OR NEW.progress_pct IS NOT OLD.progress_pct
    UNION ALL SELECT 'status'
      WHERE NEW.status IS NOT OLD.status OR NEW.finished_at IS NOT OLD.finished_at
    UNION ALL SELECT 'opened' WHERE NEW.last_opened_at IS NOT OLD.last_opened_at
    UNION ALL SELECT 'furthest'
      WHERE NEW.furthest_cfi IS NOT OLD.furthest_cfi OR NEW.furthest_pct IS NOT OLD.furthest_pct
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_annotations_insert AFTER INSERT ON annotations
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'annotation', NEW.id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'book' AS f UNION ALL SELECT 'type' UNION ALL SELECT 'range' UNION ALL SELECT 'text'
    UNION ALL SELECT 'note' UNION ALL SELECT 'colour' UNION ALL SELECT 'created'
    UNION ALL SELECT 'deleted'
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_annotations_update AFTER UPDATE ON annotations
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'annotation', NEW.id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'range' AS f WHERE NEW.cfi_range IS NOT OLD.cfi_range
    UNION ALL SELECT 'note' WHERE NEW.note IS NOT OLD.note
    UNION ALL SELECT 'colour' WHERE NEW.colour IS NOT OLD.colour
    UNION ALL SELECT 'deleted' WHERE NEW.deleted_at IS NOT OLD.deleted_at
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_collections_insert AFTER INSERT ON collections
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'collection', NEW.id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'name' AS f UNION ALL SELECT 'rule' UNION ALL SELECT 'created'
    UNION ALL SELECT 'deleted'
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_collections_update AFTER UPDATE ON collections
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at)
  SELECT 'collection', NEW.id, f, CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER) FROM (
    SELECT 'name' AS f WHERE NEW.name IS NOT OLD.name
    UNION ALL SELECT 'rule'
      WHERE NEW.is_smart IS NOT OLD.is_smart OR NEW.rule_json IS NOT OLD.rule_json
    UNION ALL SELECT 'deleted' WHERE NEW.deleted_at IS NOT OLD.deleted_at
  ) WHERE true
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_collection_books_insert AFTER INSERT ON collection_books
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('member', NEW.collection_id || ' ' || NEW.book_id,
    'in', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_collection_books_delete AFTER DELETE ON collection_books
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('member', OLD.collection_id || ' ' || OLD.book_id,
    'in', CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_settings_insert AFTER INSERT ON settings
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('setting', NEW.scope || ' ' || NEW.key, 'value',
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_settings_update AFTER UPDATE ON settings
WHEN NEW.value_json IS NOT OLD.value_json AND NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('setting', NEW.scope || ' ' || NEW.key, 'value',
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_reading_sessions_insert AFTER INSERT ON reading_sessions
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('session', NEW.id, 'session',
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

CREATE TRIGGER sync_reading_sessions_update AFTER UPDATE ON reading_sessions
WHEN NOT EXISTS (SELECT 1 FROM sync_mute)
BEGIN
  INSERT INTO sync_dirty (entity, local_key, field, changed_at) VALUES ('session', NEW.id, 'session',
    CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER))
  ON CONFLICT (entity, local_key, field) DO UPDATE SET changed_at = excluded.changed_at;
END;

-- What the library already holds goes out on the first sync, stamped with when it last
-- changed, so the latest change still wins between devices that were used before sync.
-- A book's details go only if something has changed the book since it was added.

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'book', b.id, f.f, CAST((coalesce(julianday(b.updated_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM books b, (
  SELECT 'title' AS f UNION ALL SELECT 'description' UNION ALL SELECT 'publisher'
  UNION ALL SELECT 'authors' UNION ALL SELECT 'series' UNION ALL SELECT 'tags'
  UNION ALL SELECT 'archived' UNION ALL SELECT 'removed'
) f
WHERE b.updated_at > b.added_at;

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'reading', rs.book_id, f.f,
  CAST((coalesce(julianday(rs.updated_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM reading_state rs, (
  SELECT 'position' AS f UNION ALL SELECT 'status' UNION ALL SELECT 'opened'
  UNION ALL SELECT 'furthest'
) f
WHERE rs.last_opened_at IS NOT NULL OR rs.status <> 'unread';

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'annotation', a.id, f.f, CAST((coalesce(julianday(a.updated_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM annotations a, (
  SELECT 'book' AS f UNION ALL SELECT 'type' UNION ALL SELECT 'range' UNION ALL SELECT 'text'
  UNION ALL SELECT 'note' UNION ALL SELECT 'colour' UNION ALL SELECT 'created'
  UNION ALL SELECT 'deleted'
) f;

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'collection', c.id, f.f, CAST((coalesce(julianday(c.updated_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM collections c, (
  SELECT 'name' AS f UNION ALL SELECT 'rule' UNION ALL SELECT 'created'
  UNION ALL SELECT 'deleted'
) f;

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'member', cb.collection_id || ' ' || cb.book_id, 'in',
  CAST((coalesce(julianday(c.updated_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM collection_books cb JOIN collections c ON c.id = cb.collection_id;

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'setting', scope || ' ' || key, 'value',
  CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER)
FROM settings;

INSERT INTO sync_dirty (entity, local_key, field, changed_at)
SELECT 'session', id, 'session', CAST((coalesce(julianday(ended_at), julianday('now')) - 2440587.5) * 86400000 AS INTEGER)
FROM reading_sessions;
