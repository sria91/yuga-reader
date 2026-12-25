import type { TocItem } from '@yuga/reader';
import { formatDuration, type BookStats } from '../../library/readingStats.ts';
import { usePanel } from './usePanel.ts';

export function TocPanel({
  items,
  stats,
  currentHref,
  onSelect,
  onClose,
}: {
  items: TocItem[];
  /** Time spent in the book so far, shown above the contents. */
  stats?: BookStats | null | undefined;
  currentHref: string | undefined;
  onSelect: (href: string) => void;
  onClose: () => void;
}) {
  const panel = usePanel<HTMLElement>(onClose);
  return (
    <div className="absolute inset-0 z-10 flex">
      <nav
        ref={panel}
        tabIndex={-1}
        aria-label="Table of contents"
        className="h-full w-80 max-w-[85%] overflow-y-auto border-r border-current/15 bg-(--reader-bg) p-2 shadow-lg"
      >
        {stats && stats.seconds > 0 && (
          <p data-testid="book-stats" className="px-3 pt-1 pb-2 text-xs opacity-70">
            Read for {formatDuration(stats.seconds)} in{' '}
            {stats.sessions === 1 ? '1 session' : `${stats.sessions} sessions`}
            {stats.leftS !== null && ` · about ${formatDuration(stats.leftS)} left`}
          </p>
        )}
        <TocList items={items} currentHref={currentHref} onSelect={onSelect} depth={0} />
      </nav>
      <button
        type="button"
        aria-label="Close contents"
        className="flex-1 bg-black/20"
        onClick={onClose}
      />
    </div>
  );
}

function TocList({
  items,
  currentHref,
  onSelect,
  depth,
}: {
  items: TocItem[];
  currentHref: string | undefined;
  onSelect: (href: string) => void;
  depth: number;
}) {
  return (
    <ol>
      {items.map((item, i) => (
        <li key={`${item.href}-${i}`}>
          <button
            type="button"
            aria-current={item.href === currentHref ? 'location' : undefined}
            style={{ paddingLeft: `${0.75 + depth}rem` }}
            className="w-full rounded px-3 py-2 text-left text-sm hover:bg-current/10 aria-[current]:font-semibold"
            onClick={() => onSelect(item.href)}
          >
            {item.label}
          </button>
          {item.children.length > 0 && (
            <TocList
              items={item.children}
              currentHref={currentHref}
              onSelect={onSelect}
              depth={depth + 1}
            />
          )}
        </li>
      ))}
    </ol>
  );
}
