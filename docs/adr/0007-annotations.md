# ADR-0007: Highlights carry their notes, and keep their text to find it again

- **Status:** Accepted
- **Date:** 2026-12-25

## Context

Phase 3 adds highlights, notes and bookmarks. The `annotations` table has been in the schema
since 0001: a type (`highlight`, `note` or `bookmark`), a CFI range, the quoted text, a note
and a colour. Several things weren't yet decided:

- how notes relate to highlights
- which styles a highlight can have
- what deleting one does
- what happens when a CFI stops pointing at the text it was made for

A CFI addresses a position in a chapter's DOM. Yuga sanitises each chapter before showing it
(`packages/reader/src/sanitize.ts`), so a change to the sanitiser can shift the DOM, and with
it what an old CFI finds. The plan's risk table lists this anchor drift for Phase 3.

## Decision

- **A note belongs to a highlight.** Notes are made on selected text, and stored as a
  `highlight` row with its `note` set. "Add note" on a selection makes a yellow highlight with
  that note. The schema's `note` type is not used. A note on a whole page isn't offered; a
  bookmark marks a page.
- **Five styles:** yellow, green, blue and pink highlights, drawn at 30% opacity so they read
  on every theme, and an underline. The style is stored in `colour` by name, not as a colour
  value, so the colours can change without touching saved highlights.
- **Selecting text shows a toolbar; nothing is saved until a button is chosen.** Tapping a
  highlight shows the same toolbar, with its styles marked and a Delete button.
- **Styles layer.** One passage can have several colours and an underline: each is its own
  `highlight` row with the same CFI, drawn together as one mark, the colours blending and the
  underline on top. On a tapped passage each style toggles; Delete removes them all. The
  notes panel lists the passage once, with its swatches. A note stays with the passage when
  the style holding it is taken off.
- **A bookmark is a page's start.** It keeps the CFI where the page begins and how the page
  begins (up to 120 characters) as its label. A page counts as bookmarked when a bookmark
  falls within it, so it stays found after a font or margin change moves where pages break.
- **Deleting marks, it doesn't erase.** `deleted_at` is set, so sync (Phase 4) can carry the
  deletion to other devices.
- **The quoted text is the fallback anchor.** While drawing a highlight, the reader checks that
  its CFI finds the same text, ignoring how whitespace runs. If not, it looks for the text in
  the chapter. If it finds the text, it draws it there and the app saves the new CFI; if not,
  it draws where the CFI points. Each highlight is moved at most once a session, so two
  disagreeing anchors can't chase each other.
- **Annotations belong to the book's row.** A scan keeps the row through moves, renames and a
  file's absence and return, by content hash (ADR-0003), so annotations survive all of these.

## Consequences

- A book whose file changes (a new edition, or an edit in Calibre) has a new content hash, so
  it becomes a new book without the old one's annotations. The quoted text would let a later
  version carry them across, but that isn't done yet.
- The fallback finds the quote's first occurrence in the chapter. A short quote that appears
  more than once may be re-anchored to the wrong copy. Prefix and suffix context would fix
  that, at the cost of a schema change.
- Search within a book (next in Phase 3) can reuse the same drawing, through foliate-js's
  overlay, with its own style.
