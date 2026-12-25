import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import type {
  BookSort,
  BookStatusFilter,
  CalibreImportSummary,
  LibraryView,
  ScanProgress,
  ScanSummary,
} from '../../library/library.ts';
import type { Collection } from '../../library/collections.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { useLibraryFolder, type ScanState } from '../../library/useScan.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { BookGrid } from './BookGrid.tsx';
import { useCollections } from '../../library/useCollections.ts';
import { CollectionBar, CollectionDialog } from './Collections.tsx';
import { EditBookDialog } from './EditBookDialog.tsx';
import { SelectionBar } from './Selection.tsx';
import { Menu } from '../../components/Menu.tsx';
import { libraryFile } from '../../library/annotationExport.ts';
import { CalibreImportDialog, CalibreImportSummaryView } from './CalibreImport.tsx';
import {
  FolderIcon,
  ImportIcon,
  JsonFileIcon,
  MarkdownFileIcon,
  MoreIcon,
  RescanIcon,
  SelectIcon,
  StatsIcon,
  StopIcon,
} from './LibraryIcons.tsx';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
/** A toolbar button: an icon and its label, the icon alone on phones. */
const toolButtonClass = `${buttonClass} inline-flex items-center gap-1.5 max-sm:px-2.5 enabled:hover:bg-stone-100 dark:enabled:hover:bg-stone-800`;
const toolLabel = 'max-sm:sr-only';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

export function LibraryScreen({
  onOpenBook,
  onShowStats,
}: {
  onOpenBook?: (bookId: string) => void;
  onShowStats?: () => void;
}) {
  const platform = usePlatform();
  const library = useLibrary();
  const { folder, remembersAccess, scan, rescan, stopScan, chooseFolder, reconnect, scanOnStart } =
    useLibraryFolder();

  const { data: info } = useQuery({ queryKey: ['platform-info'], queryFn: () => platform.info() });
  const queryClient = useQueryClient();
  const { data: view } = useQuery({
    queryKey: ['library-view'],
    queryFn: () => library.getLibraryView(),
  });
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  // Typing stays responsive in a large library: the grid catches up.
  const deferredSearch = useDeferredValue(search.trim());
  const { data: books } = useQuery({
    queryKey: ['books', { search: deferredSearch, ...view }],
    queryFn: () => library.listBooks({ search: deferredSearch, ...view }),
    enabled: !!view,
    // Keeps the grid in place while the next results load, instead of flashing "Loading…".
    placeholderData: keepPreviousData,
  });
  // Under the ['books'] key, so it refreshes whenever the books do.
  const { data: duplicateCount } = useQuery({
    queryKey: ['books', 'duplicate-count'],
    queryFn: async () => (await library.listBooks({ status: 'duplicates' })).length,
  });
  const status = view?.status ?? 'all';
  const filtered = !!search.trim() || (view?.status ?? 'all') !== 'all' || !!view?.collection;
  const { data: collections } = useCollections();
  const shownCollection = collections?.find((c) => c.id === view?.collection);
  /** The collection dialog: `{}` to create one, `{ collection }` to edit it. */
  const [collectionDialog, setCollectionDialog] = useState<{ collection?: Collection } | null>(
    null,
  );

  // Selecting: clicks select books, and the bar at the bottom acts on them.
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [bulkDialog, setBulkDialog] = useState<'collection' | 'tags' | null>(null);
  /** The selected books still shown: a search or filter can hide some. */
  const selectedShown = useMemo(
    () => (books ?? []).filter((b) => selected.has(b.id)).map((b) => b.id),
    [books, selected],
  );
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
    setAnchor(null);
  };
  const selectAll = () => setSelected(new Set((books ?? []).map((b) => b.id)));
  const select = (index: number, range: boolean) => {
    if (!books?.[index]) return;
    const next = new Set(selected);
    if (range && anchor !== null) {
      const [from, to] = anchor < index ? [anchor, index] : [index, anchor];
      for (const b of books.slice(from, to + 1)) next.add(b.id);
    } else {
      const id = books[index].id;
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setAnchor(index);
    }
    setSelected(next);
  };
  useEffect(() => {
    if (!selecting || bulkDialog) return;
    const onKey = (e: KeyboardEvent) => {
      const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select');
      if (e.key === 'Escape' && !typing) stopSelecting();
      if (e.key === 'a' && (e.metaKey || e.ctrlKey) && !typing) {
        e.preventDefault();
        setSelected(new Set((books ?? []).map((b) => b.id)));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, bulkDialog, books]);

  const changeView = (change: Partial<LibraryView>) => {
    if (!view) return;
    const next = { ...view, ...change };
    queryClient.setQueryData(['library-view'], next);
    void library.saveLibraryView(next);
  };

  useEffect(scanOnStart, [scanOnStart]);
  const scanning = scan.status === 'scanning';

  // Calibre libraries in the folder (desktop only): looked for again when the folder changes.
  const { data: calibreLibraries = [] } = useQuery({
    queryKey: ['calibre-libraries', folder?.folder?.name],
    queryFn: () => platform.source.calibre!.libraries(),
    enabled: !!platform.source.calibre && folder?.access === 'granted',
  });
  const [calibreDialog, setCalibreDialog] = useState(false);
  const [calibreSummary, setCalibreSummary] = useState<CalibreImportSummary | null>(null);
  const [exported, setExported] = useState<string | null>(null);

  /** Every book's annotations, as a zip of Markdown files or one JSON file. */
  const exportAll = async (format: 'markdown' | 'json') => {
    setExported(null);
    try {
      const books = await library.annotations.exportable();
      if (!books.length) {
        setExported('No highlights, notes or bookmarks to export yet.');
        return;
      }
      const count = books.reduce((n, b) => n + b.annotations.length, 0);
      if (await platform.exportFile(libraryFile(books, format))) {
        setExported(
          `Exported ${count === 1 ? '1 annotation' : `${count} annotations`} from ${
            books.length === 1 ? '1 book' : `${books.length} books`
          }.`,
        );
      }
    } catch (e) {
      setExported(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 px-6 py-4 dark:border-stone-700">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold">Library</h1>
          {folder?.folder && (
            <p className="truncate text-xs text-stone-500 dark:text-stone-400">
              Folder: <span data-testid="library-folder-name">{folder.folder.name}</span>
            </p>
          )}
        </div>
        {folder?.access === 'granted' && (
          <div className="flex gap-2">
            <button
              type="button"
              // Without lasting access the picked files are a snapshot: rescanning means picking again.
              onClick={() =>
                scanning ? stopScan() : void (remembersAccess ? rescan() : reconnect())
              }
              className={toolButtonClass}
            >
              {scanning ? <StopIcon /> : <RescanIcon />}
              <span className={toolLabel}>{scanning ? 'Stop scan' : 'Rescan'}</span>
            </button>
            {calibreLibraries.length > 0 && (
              <button
                type="button"
                disabled={scanning}
                onClick={() => setCalibreDialog(true)}
                className={toolButtonClass}
              >
                <ImportIcon />
                <span className={toolLabel}>Import from Calibre</span>
              </button>
            )}
            <button
              type="button"
              disabled={scanning}
              onClick={() => {
                setCalibreSummary(null);
                void chooseFolder();
              }}
              className={toolButtonClass}
            >
              <FolderIcon />
              <span className={toolLabel}>Change folder</span>
            </button>
            <Menu
              label="More"
              buttonClassName={`${toolButtonClass} aria-expanded:bg-stone-100 dark:aria-expanded:bg-stone-800`}
              items={[
                ...(onShowStats
                  ? [{ label: 'Reading statistics', icon: <StatsIcon />, onSelect: onShowStats }]
                  : []),
                {
                  label: 'Export all annotations as Markdown…',
                  icon: <MarkdownFileIcon />,
                  onSelect: () => void exportAll('markdown'),
                },
                {
                  label: 'Export all annotations as JSON…',
                  icon: <JsonFileIcon />,
                  onSelect: () => void exportAll('json'),
                },
              ]}
            >
              <MoreIcon />
              <span className={toolLabel}>More</span>
            </Menu>
          </div>
        )}
      </header>

      {folder?.access === 'prompt' && folder.folder && (
        <div className="flex flex-wrap items-center gap-3 border-b border-stone-200 px-6 py-3 text-sm dark:border-stone-700">
          <p className="flex-1">
            {remembersAccess
              ? `Yuga needs your permission again to read “${folder.folder.name}”.`
              : 'This browser can’t keep access to a folder between visits, so choose it again each time.'}
          </p>
          <button type="button" onClick={() => void reconnect()} className={primaryButtonClass}>
            {remembersAccess
              ? `Allow access to “${folder.folder.name}”`
              : `Choose “${folder.folder.name}” again`}
          </button>
        </div>
      )}

      <div role="status" aria-live="polite" className="px-6 empty:hidden">
        <ScanStatus scan={scan} />
        {calibreSummary && <CalibreImportSummaryView summary={calibreSummary} />}
        {exported && <p className="py-2 text-sm">{exported}</p>}
      </div>

      <main className={`flex flex-1 flex-col ${selecting ? 'pb-36' : ''}`}>
        {view && books && (books.length > 0 || filtered) && (
          <CollectionBar
            active={view.collection}
            onSelect={(collection) => changeView({ collection })}
            onEdit={(collection) => setCollectionDialog({ collection })}
            onCreate={() => setCollectionDialog({})}
          />
        )}
        {view && books && (books.length > 0 || filtered) && (
          <LibraryToolbar
            view={view}
            search={search}
            count={books.length}
            onSearch={setSearch}
            onChange={changeView}
            selecting={selecting}
            onSelecting={() => (selecting ? stopSelecting() : setSelecting(true))}
            duplicates={duplicateCount ?? 0}
          />
        )}

        {VIEW_NOTES[status] && books && books.length > 0 && (
          <p className="px-6 pt-3 text-sm text-stone-600 dark:text-stone-300">
            {VIEW_NOTES[status]}
          </p>
        )}
        {books && books.length > 0 ? (
          <BookGrid
            books={books}
            // Removed books aren't opened or edited: restore them first.
            onOpenBook={status === 'removed' ? undefined : onOpenBook}
            onEditBook={status === 'removed' ? undefined : setEditing}
            selected={selecting ? selected : undefined}
            onSelect={select}
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            {!books || !folder ? (
              <p className="text-lg font-medium">Loading…</p>
            ) : folder.access === 'none' ? (
              <>
                <p className="text-lg font-medium">Choose your library folder</p>
                <p className="max-w-sm text-sm text-stone-500 dark:text-stone-400">
                  Yuga reads the EPUB books in a folder and its subfolders, where they are. Nothing
                  is copied.
                </p>
                <button
                  type="button"
                  onClick={() => void chooseFolder()}
                  className={primaryButtonClass}
                >
                  Choose folder
                </button>
              </>
            ) : shownCollection && !search.trim() && view?.status === 'all' ? (
              <>
                <p className="text-lg font-medium">
                  {shownCollection.rule
                    ? `No books match the rules of “${shownCollection.name}” yet`
                    : `No books in “${shownCollection.name}” yet`}
                </p>
                <p className="max-w-sm text-sm text-stone-500 dark:text-stone-400">
                  {shownCollection.rule
                    ? 'Books appear here as soon as they match.'
                    : 'Use Edit on a book to add it to this collection.'}
                </p>
              </>
            ) : filtered ? (
              <>
                <p className="text-lg font-medium">
                  {(!search.trim() && EMPTY_VIEWS[status]) || 'No matching books'}
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    changeView({ status: 'all', collection: null });
                  }}
                  className={buttonClass}
                >
                  Show all books
                </button>
              </>
            ) : scanning ? (
              <p className="text-lg font-medium">Looking for books…</p>
            ) : (
              <>
                <p className="text-lg font-medium">No books found</p>
                {folder.access === 'granted' && (
                  <p className="text-sm text-stone-500 dark:text-stone-400">
                    Add EPUB files to “{folder.folder?.name}”, then rescan.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </main>

      {selecting && (
        <SelectionBar
          selected={selectedShown}
          shown={books?.length ?? 0}
          status={status}
          collection={shownCollection}
          dialog={bulkDialog}
          onDialog={setBulkDialog}
          onSelectAll={selectAll}
          onSelectNone={() => setSelected(new Set())}
          onDone={stopSelecting}
        />
      )}
      {calibreDialog && folder?.folder && (
        <CalibreImportDialog
          libraries={calibreLibraries}
          folderName={folder.folder.name}
          onClose={(summary) => {
            setCalibreDialog(false);
            if (summary) setCalibreSummary(summary);
          }}
        />
      )}
      {editing && <EditBookDialog bookId={editing} onClose={() => setEditing(null)} />}
      {collectionDialog && (
        <CollectionDialog
          {...collectionDialog}
          onClose={(show) => {
            setCollectionDialog(null);
            if (show !== undefined) changeView({ collection: show });
          }}
        />
      )}

      <footer className="px-6 py-3 text-xs text-stone-500 dark:text-stone-400">
        {info ? `${info.kind} · ${info.os} · core ${info.coreVersion}` : 'Loading…'}
      </footer>
    </div>
  );
}

const SORT_LABELS: Record<BookSort, string> = {
  added: 'Recently added',
  title: 'Title',
  author: 'Author',
  recent: 'Recently read',
};

const STATUS_LABELS: Record<BookStatusFilter, string> = {
  all: 'All books',
  unread: 'Unread',
  reading: 'Reading',
  finished: 'Finished',
  duplicates: 'Possible duplicates',
  archived: 'Archived',
  removed: 'Removed',
};

/** What the views that aren't the library proper show, said above their books. */
const VIEW_NOTES: Partial<Record<BookStatusFilter, string>> = {
  duplicates:
    'Books with the same title and authors. Select the copies you don’t need, then archive or remove them.',
  archived: 'Archived books are kept out of the library and its collections, with their progress.',
  removed:
    'Removed books are ignored by Yuga, though their files stay in the folder. Select books to restore them.',
};

const EMPTY_VIEWS: Partial<Record<BookStatusFilter, string>> = {
  duplicates: 'No possible duplicates',
  archived: 'No archived books',
  removed: 'No removed books',
};

const fieldClass =
  'rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800';

function LibraryToolbar({
  view,
  search,
  count: shown,
  onSearch,
  onChange,
  selecting,
  onSelecting,
  duplicates,
}: {
  view: LibraryView;
  search: string;
  count: number;
  onSearch: (search: string) => void;
  onChange: (change: Partial<LibraryView>) => void;
  selecting: boolean;
  onSelecting: () => void;
  /** How many books look like duplicates, for the Show menu. */
  duplicates: number;
}) {
  return (
    <div role="search" className="flex flex-wrap items-center gap-3 px-6 pt-4">
      <input
        type="search"
        aria-label="Search library"
        placeholder="Search title, author, series…"
        value={search}
        onChange={(e) => onSearch(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && onSearch('')}
        className={`${fieldClass} min-w-0 flex-1 basis-48`}
      />
      <label className="flex items-center gap-2 text-sm">
        Sort
        <select
          value={view.sort}
          onChange={(e) => onChange({ sort: e.target.value as BookSort })}
          className={fieldClass}
        >
          {Object.entries(SORT_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        Show
        <select
          value={view.status}
          onChange={(e) => onChange({ status: e.target.value as BookStatusFilter })}
          className={fieldClass}
        >
          {(['all', 'unread', 'reading', 'finished'] as const).map((value) => (
            <option key={value} value={value}>
              {STATUS_LABELS[value]}
            </option>
          ))}
          <optgroup label="Tidy up">
            {(['duplicates', 'archived', 'removed'] as const).map((value) => (
              <option key={value} value={value}>
                {value === 'duplicates' && duplicates
                  ? `${STATUS_LABELS[value]} (${duplicates.toLocaleString()})`
                  : STATUS_LABELS[value]}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <p className="text-xs text-stone-500 dark:text-stone-400" data-testid="book-count">
        {count(shown, 'book')}
      </p>
      <button
        type="button"
        aria-pressed={selecting}
        onClick={onSelecting}
        className={`${toolButtonClass} aria-pressed:bg-stone-100 dark:aria-pressed:bg-stone-800`}
      >
        <SelectIcon />
        <span className={toolLabel}>Select</span>
      </button>
    </div>
  );
}

function ScanStatus({ scan }: { scan: ScanState }) {
  if (scan.status === 'scanning')
    return <p className="py-2 text-sm">{progressText(scan.progress)}</p>;
  if (scan.status === 'failed')
    return <p className="py-2 text-sm text-red-700 dark:text-red-400">Scan failed: {scan.error}</p>;
  if (scan.status === 'done') return <ScanSummaryView summary={scan.summary} />;
  return null;
}

function progressText(progress: ScanProgress | null): string {
  if (!progress) return 'Scanning…';
  if (progress.phase === 'listing') return `Scanning… found ${count(progress.found, 'book')}`;
  return `Scanning… reading ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()}`;
}

function count(n: number, noun: string): string {
  return `${n.toLocaleString()} ${n === 1 ? noun : `${noun}s`}`;
}

function ScanSummaryView({ summary }: { summary: ScanSummary }) {
  const { added, restored, removed, duplicates, failed, stopped } = summary;
  const parts = [
    added && `${count(added, 'book')} added`,
    restored && `${restored.toLocaleString()} back`,
    removed && `${removed.toLocaleString()} no longer in the folder`,
    duplicates.length && `${count(duplicates.length, 'duplicate')} skipped`,
    failed.length && `${failed.length.toLocaleString()} couldn’t be read`,
  ].filter(Boolean);
  return (
    <div className="py-2 text-sm">
      <p>
        {stopped
          ? `Scan stopped${parts.length ? `: ${parts.join(' · ')}` : ''}. Yuga won’t rescan on its own until you click Rescan.`
          : parts.length
            ? `${parts.join(' · ')}.`
            : 'Library is up to date.'}
      </p>
      {failed.length > 0 && (
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer">Files that couldn’t be read</summary>
          <ul className="mt-1 text-red-700 dark:text-red-400">
            {failed.map((f) => (
              <li key={f.path}>
                {f.path}: {f.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
