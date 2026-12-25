-- 0004_reading_stats: reading time, sessions and when books were finished
-- (docs/adr/0011-reading-statistics.md).
--
-- reading_sessions  one sitting with a book: from opening it, or coming back after an idle
--                   spell, until closing it or leaving it idle. active_s counts only the time
--                   the reader was in use; idle time is not counted. A session ends at local
--                   midnight, so each one belongs to a single day.
--   day             the reader's local date (YYYY-MM-DD) when the session was recorded.
--                   Statistics group by it, so a streak keeps to the days the reader lived.
--   start_pct, end_pct  where in the book the session began and ended (0-100), for the
--                   estimate of the time left.
--
-- reading_state.finished_at  when the book was finished. Books finished before this
--                   migration take their last update as the best guess.
-- reading_state.time_read_s  now kept as the sum of the book's sessions.

CREATE TABLE reading_sessions (
  id          TEXT PRIMARY KEY,                  -- UUID v7
  book_id     TEXT NOT NULL REFERENCES books (id) ON DELETE CASCADE,
  day         TEXT NOT NULL,
  started_at  TEXT NOT NULL,
  ended_at    TEXT NOT NULL,
  active_s    INTEGER NOT NULL CHECK (active_s >= 0),
  start_pct   REAL CHECK (start_pct BETWEEN 0 AND 100),
  end_pct     REAL CHECK (end_pct BETWEEN 0 AND 100)
);
CREATE INDEX reading_sessions_day ON reading_sessions (day);
CREATE INDEX reading_sessions_book ON reading_sessions (book_id);

ALTER TABLE reading_state ADD COLUMN finished_at TEXT;
UPDATE reading_state SET finished_at = updated_at WHERE status = 'finished';
