import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { BookSummary } from '../../library/library.ts';
import { BookCover, FormatMark } from './BookCover.tsx';

/** Narrowest card (8rem) and the gap between cards (1.5rem), in CSS pixels. */
const MIN_CARD = 128;
const GAP = 24;
/** Title, author and progress bar under the cover. */
const CAPTION = 64;

/**
 * The library grid. Only the rows near the viewport are in the DOM, so a
 * library of thousands of books scrolls, searches and re-sorts at full speed.
 * The page itself scrolls; columns fill the width like `auto-fill`.
 */
export function BookGrid({
  books,
  onOpenBook,
  onEditBook,
  selected,
  onSelect,
}: {
  books: BookSummary[];
  onOpenBook?: ((bookId: string) => void) | undefined;
  onEditBook?: ((bookId: string) => void) | undefined;
  /** Set while selecting: a click then selects a book instead of opening it. */
  selected?: ReadonlySet<string> | undefined;
  /** A card was clicked while selecting; `range` when Shift was held. */
  onSelect?: ((index: number, range: boolean) => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  // Where the grid starts on the page: the scan status above it can grow and shrink.
  const [offset, setOffset] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      setWidth(el.clientWidth);
      setOffset(el.getBoundingClientRect().top + window.scrollY);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    // Measured on the next frame, not inside the callback: the grid's own
    // height follows the measurement and resizes the page, which would
    // otherwise re-trigger the observer in the same frame (a "ResizeObserver loop").
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(el);
    // The grid moves down when anything above it grows, which grows the page.
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const columns = Math.max(1, Math.floor((width + GAP) / (MIN_CARD + GAP)));
  const cardWidth = width ? (width - GAP * (columns - 1)) / columns : MIN_CARD;
  const rows = Math.ceil(books.length / columns);

  const virtualizer = useWindowVirtualizer({
    count: rows,
    estimateSize: () => cardWidth * 1.5 + CAPTION + GAP,
    overscan: 3,
    scrollMargin: offset,
    // Rows measured on the next frame, as the grid's own size is: measured at once, a row that
    // grows (the window widened) grows the page in the same frame (a "ResizeObserver loop").
    useAnimationFrameWithResizeObserver: true,
  });
  // Column count changes regroup the books into rows: measure them afresh.
  useLayoutEffect(() => virtualizer.measure(), [virtualizer, columns]);

  return (
    <div ref={ref} className="mx-6 my-6 flex-1" data-testid="book-grid">
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            className="absolute top-0 left-0 grid w-full items-start gap-6 pb-6"
            style={{
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
              transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)`,
            }}
          >
            {books.slice(row.index * columns, (row.index + 1) * columns).map((book, i) => {
              const index = row.index * columns + i;
              return selected ? (
                <BookCard
                  key={book.id}
                  book={book}
                  selected={selected.has(book.id)}
                  onOpen={(_, range) => onSelect?.(index, range)}
                />
              ) : (
                <BookCard key={book.id} book={book} onOpen={onOpenBook} onEdit={onEditBook} />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function BookCard({
  book,
  selected,
  onOpen,
  onEdit,
}: {
  book: BookSummary;
  /** Defined while selecting: the card is a toggle button. */
  selected?: boolean | undefined;
  onOpen?: ((bookId: string, range: boolean) => void) | undefined;
  onEdit?: ((bookId: string) => void) | undefined;
}) {
  const titleId = useId();
  return (
    <article className="group relative">
      <button
        type="button"
        aria-pressed={selected}
        onClick={(e) => onOpen?.(book.id, e.shiftKey)}
        // Shift-click selects a range: don't let it also select the page's text.
        onMouseDown={(e) => selected !== undefined && e.shiftKey && e.preventDefault()}
        className="flex w-full flex-col gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-4"
      >
        <span className="relative block">
          <BookCover coverPath={book.coverPath} title={book.title} />
          {book.format === 'pdf' && <FormatMark className="absolute bottom-1.5 left-1.5" />}
          {selected !== undefined && (
            <span
              aria-hidden="true"
              className={`absolute inset-0 rounded ${
                selected ? 'bg-stone-900/25 ring-4 ring-stone-900 dark:ring-stone-100' : ''
              }`}
            >
              <span
                className={`absolute top-1.5 right-1.5 flex size-6 items-center justify-center rounded-full border-2 text-sm font-bold shadow ${
                  selected
                    ? 'border-stone-900 bg-stone-900 text-stone-50 dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
                    : 'border-white bg-white/70 text-transparent'
                }`}
              >
                ✓
              </span>
            </span>
          )}
        </span>
        {book.progressPct > 0 && (
          <div
            role="progressbar"
            aria-label={`${Math.round(book.progressPct)}% read`}
            aria-valuenow={Math.round(book.progressPct)}
            className="h-1 overflow-hidden rounded bg-stone-200 dark:bg-stone-700"
          >
            <div
              className="h-full bg-stone-700 dark:bg-stone-300"
              style={{ width: `${book.progressPct}%` }}
            />
          </div>
        )}
        <span>
          <span id={titleId} className="line-clamp-2 text-sm font-medium">
            {book.title}
          </span>
          {book.authors && (
            <span className="line-clamp-1 text-xs text-stone-500 dark:text-stone-400">
              {book.authors}
            </span>
          )}
        </span>
      </button>
      {onEdit && (
        // Shown on hover or focus where there is a pointer; always on touch screens.
        <button
          type="button"
          aria-label="Edit details"
          aria-describedby={titleId}
          onClick={() => onEdit(book.id)}
          className="absolute top-1.5 right-1.5 rounded-full bg-white/90 px-2 py-0.5 text-xs font-semibold text-stone-900 opacity-0 shadow group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100"
        >
          Edit
        </button>
      )}
    </article>
  );
}
