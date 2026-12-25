import type { SearchMatch } from '@yuga/reader';
import { useEffect, useId, useRef, useState } from 'react';
import { firstResults, SHOWN_RESULTS, type SearchState } from './searchState.ts';
import { usePanel } from './usePanel.ts';

/** A magnifying glass in the text's colour. */
export function SearchIcon({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
    >
      <circle cx="10.5" cy="10.5" r="6" />
      <path d="m15 15 5.5 5.5" />
    </svg>
  );
}

function statusText(search: SearchState): string {
  if (search.progress !== null) return `Searching… ${Math.round(search.progress * 100)}%`;
  if (!search.query) return '';
  if (search.count === 0) return `No results for “${search.query}”`;
  const n = search.count.toLocaleString();
  const shown =
    search.count > SHOWN_RESULTS ? ` (showing the first ${SHOWN_RESULTS.toLocaleString()})` : '';
  return `${n} ${search.count === 1 ? 'result' : 'results'}${shown}`;
}

export function SearchPanel({
  search,
  onSearch,
  onSelect,
  onClear,
  onClose,
}: {
  search: SearchState;
  onSearch: (query: string) => void;
  onSelect: (match: SearchMatch) => void;
  onClear: () => void;
  onClose: () => void;
}) {
  const panel = usePanel<HTMLElement>(onClose);
  const input = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const [query, setQuery] = useState(search.query);
  // After usePanel's focus, so typing can start at once.
  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, []);

  const groups = firstResults(search.groups);

  return (
    <div className="absolute inset-0 z-10 flex">
      <button
        type="button"
        aria-label="Close search"
        className="flex-1 bg-black/20"
        onClick={onClose}
      />
      <section
        ref={panel}
        tabIndex={-1}
        aria-labelledby={titleId}
        className="flex h-full w-96 max-w-[90%] flex-col border-l border-current/15 bg-(--reader-bg) shadow-lg"
      >
        <h2 id={titleId} className="sr-only">
          Search
        </h2>
        <form
          role="search"
          className="flex items-center gap-2 border-b border-current/15 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) onSearch(query.trim());
          }}
        >
          <input
            ref={input}
            type="search"
            aria-label="Search this book"
            placeholder="Search this book"
            enterKeyHint="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="min-w-0 flex-1 rounded-md border border-current/25 bg-transparent px-3 py-1.5 text-sm"
          />
          {search.query && (
            <button
              type="button"
              className="rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-current/10"
              onClick={() => {
                setQuery('');
                onClear();
                input.current?.focus();
              }}
            >
              Clear
            </button>
          )}
        </form>
        <p role="status" className="px-5 pt-2 text-xs opacity-70 empty:hidden">
          {statusText(search)}
        </p>
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          {groups.map((g, i) => (
            <section key={i} className="pb-2">
              <h3 className="px-2 py-1 text-xs font-semibold opacity-70">{g.chapter}</h3>
              <ol className="flex flex-col">
                {g.matches.map((m) => (
                  <li key={m.cfi}>
                    <button
                      type="button"
                      className="w-full rounded-md px-2 py-1.5 text-left text-sm hover:bg-current/5"
                      onClick={() => onSelect(m)}
                    >
                      <span className="line-clamp-3">
                        {m.excerpt.pre}
                        <mark className="rounded-sm bg-amber-400/40 px-0.5 text-inherit">
                          {m.excerpt.match}
                        </mark>
                        {m.excerpt.post}
                      </span>
                    </button>
                  </li>
                ))}
              </ol>
            </section>
          ))}
        </div>
      </section>
    </div>
  );
}
