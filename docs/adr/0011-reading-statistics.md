# ADR-0011: Reading statistics come from sessions of active reading time

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Phase 3 adds reading statistics: time read today, this week and this year, a daily reading
streak, books finished, and per book the time spent and the time left. An open book is not
the same as a book being read: a reader left open on a desk, or a phone put down, must not
count.

## Decision

- **What is recorded:** sessions, in `reading_sessions` (migration 0004): the book, the local
  day, start and end, the active seconds, and where in the book it began and ended. All the
  figures are worked out from them when asked, so a change in how they are shown needs no new
  data. `reading_state.time_read_s` is kept as the book's total, and `finished_at` says when a
  book was finished.
- **Active time:** the reader reports activity: a page shown, a selection, a key press or tap,
  read aloud going on (every 30 s while it plays), the app coming back to the front. Time
  between two reports counts if they are at most 5 minutes apart. A longer gap counts for
  nothing and starts a new session. Hiding the app pauses the timer; coming back within 5
  minutes goes on with the same session. The cost is the last page before a long pause,
  which goes uncounted: better too little than an evening on the desk.
- **Days are local:** a session takes the reader's local date and ends at midnight, so each
  belongs to one day. Statistics group by that date as recorded, so travelling doesn't move
  past reading to other days.
- **Saving:** every 30 s while reading, when the app is hidden, and when the book closes.
  The same session is saved again as it grows (by its id).
- **Streak:** consecutive days with at least a minute of reading. It is still current until
  the end of the day after the last reading day, and the screen then says to read today to
  keep it.
- **Finished:** when a book reaches its last 0.5% or is marked finished, the first time.
  Marking it unread clears it. Books finished before migration 0004 take their last update.
- **Time left:** the book's reading pace (active time over the share of the book it covered)
  times what is left. Sessions that moved faster than 5% of the book a minute were jumps, not
  reading, and are left out. Shown after 5 minutes and 1% of the book.
- **Where:** a Statistics screen from the library's More menu (today, last 7 days, this year,
  streak, a bar chart of the last 30 days with a table view, books finished this year); in
  the reader, the time left in the footer and the time and sessions in the contents.

## Consequences

- Reading on two devices is counted on each; sync (Phase 4) will merge sessions by id.
- A reader who reads one page for more than 5 minutes loses that page's time.
