import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { BookSummary } from '../../library/library.ts';
import { BookCover, FormatMark } from './BookCover.tsx';

/** Each row: a 40 × 60 px cover and its padding. */
const ROW = 76;

/** Columns after the title, hidden on narrower screens. */
const columns =
  'grid-cols-[2.5rem_minmax(0,1fr)_6rem] sm:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,12rem)_6rem] lg:grid-cols-[2.5rem_minmax(0,1fr)_minmax(0,12rem)_6rem_7rem_7rem]';
const wide = 'max-sm:hidden';
const widest = 'max-lg:hidden';

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const shortDate = (iso: string) => dateFormat.format(new Date(iso));

function seriesText(series: BookSummary['series']): string {
  if (!series) return '';
  return series.index === null ? series.name : `${series.name} #${series.index.toLocaleString()}`;
}

/**
 * The library as a list of book details, one row per book: cover, title and
 * authors, series, progress, and when it was opened and added. Virtualised
 * like the grid, so thousands of books scroll at full speed.
 */
export function BookList({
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
  /** A row was clicked while selecting; `range` when Shift was held. */
  onSelect?: ((index: number, range: boolean) => void) | undefined;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Where the list starts on the page: the scan status above it can grow and shrink.
  const [offset, setOffset] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setOffset(el.getBoundingClientRect().top + window.scrollY);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  const virtualizer = useWindowVirtualizer({
    count: books.length,
    estimateSize: () => ROW,
    overscan: 8,
    scrollMargin: offset,
  });

  return (
    <div className="mx-6 my-4 flex-1" data-testid="book-list">
      {/* Column names for sighted readers; each cell says what it is to screen readers. */}
      <div
        aria-hidden="true"
        className={`grid ${columns} items-end gap-4 border-b border-stone-200 pr-14 pl-2 pb-2 text-xs font-medium text-stone-500 dark:border-stone-700 dark:text-stone-400`}
      >
        <span />
        <span>Title</span>
        <span className={wide}>Series</span>
        <span>Progress</span>
        <span className={widest}>Last opened</span>
        <span className={widest}>Added</span>
      </div>
      <div ref={ref} className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const book = books[row.index]!;
          return (
            <div
              key={book.id}
              className="absolute top-0 left-0 w-full"
              style={{
                height: ROW,
                transform: `translateY(${row.start - virtualizer.options.scrollMargin}px)`,
              }}
            >
              {selected ? (
                <BookRow
                  book={book}
                  selected={selected.has(book.id)}
                  onOpen={(_, range) => onSelect?.(row.index, range)}
                />
              ) : (
                <BookRow book={book} onOpen={onOpenBook} onEdit={onEditBook} />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BookRow({
  book,
  selected,
  onOpen,
  onEdit,
}: {
  book: BookSummary;
  /** Defined while selecting: the row is a toggle button. */
  selected?: boolean | undefined;
  onOpen?: ((bookId: string, range: boolean) => void) | undefined;
  onEdit?: ((bookId: string) => void) | undefined;
}) {
  const titleId = useId();
  const progress = Math.round(book.progressPct);
  return (
    <article className="group relative h-full border-b border-stone-100 dark:border-stone-800">
      <button
        type="button"
        aria-pressed={selected}
        onClick={(e) => onOpen?.(book.id, e.shiftKey)}
        // Shift-click selects a range: don't let it also select the page's text.
        onMouseDown={(e) => selected !== undefined && e.shiftKey && e.preventDefault()}
        className={`grid h-full w-full ${columns} items-center gap-4 rounded pr-14 pl-2 text-left hover:bg-stone-100 focus-visible:outline-2 focus-visible:-outline-offset-2 aria-pressed:bg-stone-200 dark:hover:bg-stone-800 dark:aria-pressed:bg-stone-700`}
      >
        <span className="relative block w-10">
          <BookCover coverPath={book.coverPath} title={book.title} compact />
          {selected !== undefined && (
            <span
              aria-hidden="true"
              className={`absolute -top-1 -right-1 flex size-5 items-center justify-center rounded-full border-2 text-xs font-bold shadow ${
                selected
                  ? 'border-stone-900 bg-stone-900 text-stone-50 dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
                  : 'border-white bg-white/70 text-transparent'
              }`}
            >
              ✓
            </span>
          )}
        </span>
        <span className="min-w-0">
          <span id={titleId} className="line-clamp-1 text-sm font-medium">
            {book.format === 'pdf' && <FormatMark className="me-1.5 align-[1px]" />}
            {book.title}
          </span>
          {book.authors && (
            <span className="line-clamp-1 text-xs text-stone-500 dark:text-stone-400">
              {book.authors}
            </span>
          )}
        </span>
        <span className={`${wide} line-clamp-2 text-xs text-stone-600 dark:text-stone-300`}>
          {book.series && (
            <>
              <span className="sr-only">Series: </span>
              {seriesText(book.series)}
            </>
          )}
        </span>
        <span className="flex items-center gap-2">
          {progress > 0 ? (
            <>
              <span
                role="progressbar"
                aria-label={`${progress}% read`}
                aria-valuenow={progress}
                className="h-1 flex-1 overflow-hidden rounded bg-stone-200 dark:bg-stone-700"
              >
                <span
                  className="block h-full bg-stone-700 dark:bg-stone-300"
                  style={{ width: `${book.progressPct}%` }}
                />
              </span>
              <span aria-hidden="true" className="w-8 text-right text-xs tabular-nums">
                {progress}%
              </span>
            </>
          ) : (
            <span className="text-xs text-stone-500 dark:text-stone-400">Unread</span>
          )}
        </span>
        <span className={`${widest} text-xs text-stone-600 dark:text-stone-300`}>
          {book.lastOpenedAt && (
            <>
              <span className="sr-only">Last opened </span>
              {shortDate(book.lastOpenedAt)}
            </>
          )}
        </span>
        <span className={`${widest} text-xs text-stone-600 dark:text-stone-300`}>
          <span className="sr-only">Added </span>
          {shortDate(book.addedAt)}
        </span>
      </button>
      {onEdit && (
        // Shown on hover or focus where there is a pointer; always on touch screens.
        <button
          type="button"
          aria-label="Edit details"
          aria-describedby={titleId}
          onClick={() => onEdit(book.id)}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full bg-white/90 px-2 py-0.5 text-xs font-semibold text-stone-900 opacity-0 shadow group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100 dark:bg-stone-200 [@media(hover:none)]:opacity-100"
        >
          Edit
        </button>
      )}
    </article>
  );
}
