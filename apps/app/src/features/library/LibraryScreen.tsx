import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import type {
  BookSort,
  BookStatusFilter,
  CalibreImportSummary,
  LibraryView,
  ScanProgress,
  ScanSummary,
  DuplicateFile,
} from '../../library/library.ts';
import type { Collection } from '../../library/collections.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { useLibraryFolder, type ScanState } from '../../library/useScan.ts';
import type { SyncResult } from '../../sync/engine.ts';
import { useSync } from '../../sync/useSync.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import type { BookFormat, PlatformAdapter } from '../../platform/types.ts';
import { BookGrid } from './BookGrid.tsx';
import { BookList } from './BookList.tsx';
import { useCollections } from '../../library/useCollections.ts';
import { CollectionDialog, CollectionDrawer } from './Collections.tsx';
import { EditBookDialog } from './EditBookDialog.tsx';
import { SelectionBar, type BulkDialog } from './Selection.tsx';
import { Menu } from '../../components/Menu.tsx';
import { Toast, TOAST_MS, ToastRegion } from '../../components/Toast.tsx';
import { libraryFile } from '../../library/annotationExport.ts';
import { CalibreImportDialog, CalibreImportSummaryView } from './CalibreImport.tsx';
import { SyncFolderDialog } from './SyncFolderDialog.tsx';
import {
  DrawerIcon,
  FolderIcon,
  ImportIcon,
  JsonFileIcon,
  MarkdownFileIcon,
  MoreIcon,
  FilterIcon,
  GridIcon,
  ListIcon,
  RescanIcon,
  SearchIcon,
  SelectIcon,
  SortIcon,
  StatsIcon,
  SyncIcon,
  StopIcon,
} from './LibraryIcons.tsx';
import { useBack } from '../../components/useBack.ts';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
/** A toolbar button: an icon and its label, the icon alone on phones. */
const toolButtonClass = `${buttonClass} inline-flex items-center gap-1.5 max-sm:px-2.5 enabled:hover:bg-stone-100 dark:enabled:hover:bg-stone-800`;
const toolLabel = 'max-sm:sr-only';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

/**
 * Where the library was left, for coming back from a book or the statistics:
 * the search, and how far down the page was scrolled. The sort, filter and
 * collection are kept with the library view.
 */
interface ReturnPoint {
  search: string;
  scrollY: number;
}
const returnPoints = new WeakMap<PlatformAdapter, ReturnPoint>();
/** How long to hold the place come back to while the page lays itself out. */
const SCROLL_BACK_MS = 2000;
/** The reader scrolling: scrolling back then stops. */
const USER_SCROLLS = ['wheel', 'touchstart', 'keydown', 'mousedown'] as const;

export function LibraryScreen({
  onOpenBook,
  onShowStats,
}: {
  onOpenBook?: (bookId: string) => void;
  onShowStats?: () => void;
}) {
  const platform = usePlatform();
  const library = useLibrary();
  const {
    folder,
    remembersAccess,
    scan,
    rescan,
    stopScan,
    chooseFolder,
    reconnect,
    scanned,
    watchSync,
  } = useLibraryFolder();

  const { data: info } = useQuery({ queryKey: ['platform-info'], queryFn: () => platform.info() });
  const queryClient = useQueryClient();
  const { data: view } = useQuery({
    queryKey: ['library-view'],
    queryFn: () => library.getLibraryView(),
  });
  const [returnPoint] = useState(() => returnPoints.get(platform));
  const [search, setSearch] = useState(returnPoint?.search ?? '');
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
  // Leaving the library remembers where it was, and coming back goes there.
  const remember = () => returnPoints.set(platform, { search, scrollY: window.scrollY });
  const openBook =
    onOpenBook &&
    ((bookId: string) => {
      remember();
      onOpenBook(bookId);
    });
  const showStats =
    onShowStats &&
    (() => {
      remember();
      onShowStats();
    });
  const scrollBackTo = useRef(returnPoint?.scrollY ?? null);
  const stopScrollingBack = useRef(() => {});
  useLayoutEffect(() => {
    const y = scrollBackTo.current;
    if (y === null || !books) return;
    scrollBackTo.current = null;
    // The page lays itself out over a while (covers load, cards are measured,
    // and the browser may shift the page to keep something in view): held
    // there for a moment, or until the reader scrolls.
    const until = performance.now() + SCROLL_BACK_MS;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      for (const event of USER_SCROLLS) window.removeEventListener(event, stop);
    };
    stopScrollingBack.current = stop;
    for (const event of USER_SCROLLS) window.addEventListener(event, stop, { passive: true });
    const scroll = () => {
      if (Math.abs(window.scrollY - y) > 1) window.scrollTo(0, y);
      if (performance.now() < until) frame = requestAnimationFrame(scroll);
      else stop();
    };
    scroll();
  }, [books]);
  useEffect(() => () => stopScrollingBack.current(), []);
  const status = view?.status ?? 'all';
  const filtered = !!search.trim() || (view?.status ?? 'all') !== 'all' || !!view?.collection;
  const { data: collections } = useCollections();
  const shownCollection = collections?.find((c) => c.id === view?.collection);
  // Collections: beside the books on wide screens, a drawer on narrower ones.
  const showCollections = !!view && !!books && (books.length > 0 || filtered);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The header and the toolbar stay at the top as the books scroll: the toolbar just below the
  // header, whose height changes as it wraps; and keyboard focus scrolls books into view below both.
  const headerRef = useRef<HTMLElement>(null);
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [headerHeight, setHeaderHeight] = useState(0);
  useLayoutEffect(() => {
    const header = headerRef.current;
    if (!header) return;
    const root = document.documentElement;
    const measure = () => {
      const height = header.getBoundingClientRect().height;
      setHeaderHeight(height);
      root.style.scrollPaddingTop = `${height + (toolbarRef.current?.offsetHeight ?? 0)}px`;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return () => void (root.style.scrollPaddingTop = '');
    // On the next frame, as BookGrid does: the page reflows with it (no "ResizeObserver loop").
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    observer.observe(header);
    if (toolbarRef.current) observer.observe(toolbarRef.current);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      root.style.scrollPaddingTop = '';
    };
  });
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const drawerId = useId();
  /** The collection dialog: `{}` to create one, `{ collection }` to edit it. */
  const [collectionDialog, setCollectionDialog] = useState<{ collection?: Collection } | null>(
    null,
  );

  // Selecting: clicks select books, and the bar at the bottom acts on them.
  const [selecting, setSelecting] = useState(false);
  /** How tall the selection bar is (it wraps on narrow screens): toasts go above it. */
  const [selectionBarHeight, setSelectionBarHeight] = useState(0);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<number | null>(null);
  const [bulkDialog, setBulkDialog] = useState<BulkDialog>(null);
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
  useBack(selecting ? stopSelecting : null);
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
    // With the drawer open, Escape is the drawer's: it closes it, nothing else.
    if (!selecting || bulkDialog || drawerOpen) return;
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
  }, [selecting, bulkDialog, drawerOpen, books]);

  const shelf = {
    books: books ?? [],
    // Removed books aren't opened or edited: restore them first.
    onOpenBook: status === 'removed' ? undefined : openBook,
    onEditBook: status === 'removed' ? undefined : setEditing,
    selected: selecting ? selected : undefined,
    onSelect: select,
  };

  const changeView = (change: Partial<LibraryView>) => {
    if (!view) return;
    const next = { ...view, ...change };
    queryClient.setQueryData(['library-view'], next);
    void library.saveLibraryView(next);
  };

  const sync = useSync(folder?.access === 'granted');
  const { nudge: nudgeSync, available: canSync } = sync;
  useEffect(() => {
    if (canSync) watchSync(nudgeSync);
  }, [watchSync, canSync, nudgeSync]);
  const [synced, setSynced] = useState<{ text: string; problem?: true } | null>(null);
  const syncNow = async () => {
    setSynced(null);
    const result = await sync.syncNow();
    const error = sync.state.status === 'idle' ? sync.state.error : undefined;
    setSynced(
      result
        ? { text: syncSummary(result) }
        : {
            text: `Could not sync: ${error ?? 'the library folder can’t be read.'}`,
            problem: true,
          },
    );
  };
  const scanning = scan.status === 'scanning';
  // The scan's toast, until closed or gone by: a result is shown once, not
  // again on coming back from a book.
  const [, shownAgain] = useState(0);
  const dismissScan = (state: ScanState) => {
    dismissedScans.add(state);
    shownAgain((n) => n + 1);
  };
  const scanToast =
    scan.status === 'idle' || dismissedScans.has(scan)
      ? null
      : {
          // Going on, gone wrong, or with files to look at: it stays until closed.
          lasting:
            scan.status !== 'done' ||
            !!scan.summary.stopped ||
            scan.summary.failed.length > 0 ||
            scan.summary.duplicates.length > 0,
        };

  // Calibre libraries in the folder (desktop only): looked for again when the folder changes.
  const { data: calibreLibraries = [] } = useQuery({
    queryKey: ['calibre-libraries', folder?.folder?.name],
    queryFn: () => platform.source.calibre!.libraries(),
    enabled: !!platform.source.calibre && folder?.access === 'granted',
  });
  const [calibreDialog, setCalibreDialog] = useState(false);
  const [calibreSummary, setCalibreSummary] = useState<CalibreImportSummary | null>(null);
  const [syncFolderDialog, setSyncFolderDialog] = useState(false);
  const [exported, setExported] = useState<{ text: string; problem?: true } | null>(null);

  /** Every book's annotations, as a zip of Markdown files or one JSON file. */
  const exportAll = async (format: 'markdown' | 'json') => {
    setExported(null);
    try {
      const books = await library.annotations.exportable();
      if (!books.length) {
        setExported({ text: 'No highlights, notes or bookmarks to export yet.' });
        return;
      }
      const count = books.reduce((n, b) => n + b.annotations.length, 0);
      if (await platform.exportFile(libraryFile(books, format))) {
        setExported({
          text: `Exported ${count === 1 ? '1 annotation' : `${count} annotations`} from ${
            books.length === 1 ? '1 book' : `${books.length} books`
          }.`,
        });
      }
    } catch (e) {
      setExported({
        text: `Could not export: ${e instanceof Error ? e.message : String(e)}`,
        problem: true,
      });
    }
  };

  return (
    <div
      className="flex min-h-dvh flex-col bg-stone-50 pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100"
      style={{ '--library-header': `${headerHeight}px` } as CSSProperties}
    >
      <header
        ref={headerRef}
        className="sticky top-0 z-20 flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-stone-50 px-6 pt-[calc(env(safe-area-inset-top)+1rem)] pb-4 dark:border-stone-700 dark:bg-stone-900"
      >
        <div className="flex min-w-0 items-center gap-3">
          {showCollections && (
            <button
              type="button"
              aria-label="Collections"
              aria-expanded={drawerOpen}
              aria-controls={drawerId}
              onClick={() => setDrawerOpen(true)}
              className="-ml-2 shrink-0 rounded-md p-2 hover:bg-stone-100 lg:hidden dark:hover:bg-stone-800"
            >
              <DrawerIcon />
            </button>
          )}
          <div className="min-w-0">
            <h1 className="text-xl font-semibold">Library</h1>
            {folder?.folder && (
              <p className="truncate text-xs text-stone-500 dark:text-stone-400">
                Folder: <span data-testid="library-folder-name">{folder.folder.name}</span>
              </p>
            )}
          </div>
        </div>
        {folder?.access === 'granted' && (
          <div className="flex gap-2">
            <button
              type="button"
              // Without lasting access the picked files are a snapshot: rescanning means picking again.
              onClick={() =>
                scanning
                  ? stopScan()
                  : void (remembersAccess
                      ? rescan()
                      : reconnect().then((ok) => (ok ? rescan() : undefined)))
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
                ...(canSync
                  ? [
                      { label: 'Sync now', icon: <SyncIcon />, onSelect: () => void syncNow() },
                      {
                        label: 'Clean up sync folder…',
                        icon: <FolderIcon />,
                        onSelect: () => setSyncFolderDialog(true),
                      },
                    ]
                  : []),
                ...(showStats
                  ? [{ label: 'Reading statistics', icon: <StatsIcon />, onSelect: showStats }]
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
              ? `Yuga Reader needs your permission again to read “${folder.folder.name}”.`
              : 'This browser can’t keep access to a folder between visits, so choose it again each time.'}
          </p>
          <button type="button" onClick={() => void reconnect()} className={primaryButtonClass}>
            {remembersAccess
              ? `Allow access to “${folder.folder.name}”`
              : `Choose “${folder.folder.name}” again`}
          </button>
        </div>
      )}

      <div className="flex flex-1">
        {showCollections && (
          <CollectionDrawer
            id={drawerId}
            open={drawerOpen}
            active={view.collection}
            onSelect={(collection) => changeView({ collection })}
            onEdit={(collection) => setCollectionDialog({ collection })}
            onCreate={() => setCollectionDialog({})}
            onClose={closeDrawer}
          />
        )}
        <main className={`flex min-w-0 flex-1 flex-col ${selecting ? 'pb-36' : ''}`}>
          {showCollections && (
            <h2 className="flex items-baseline gap-2 px-6 pt-4 text-lg font-semibold">
              <span data-testid="collection-heading">{shownCollection?.name ?? 'All books'}</span>
              <span
                className="text-sm font-normal text-stone-500 dark:text-stone-400"
                data-testid="book-count"
              >
                {count(books.length, 'book')}
              </span>
            </h2>
          )}
          {view && books && (books.length > 0 || filtered) && (
            <div
              ref={toolbarRef}
              className="sticky top-(--library-header) z-10 bg-stone-50 pb-3 dark:bg-stone-900"
            >
              <LibraryToolbar
                view={view}
                search={search}
                onSearch={setSearch}
                onChange={changeView}
                selecting={selecting}
                onSelecting={() => (selecting ? stopSelecting() : setSelecting(true))}
                duplicates={duplicateCount ?? 0}
              />
            </div>
          )}

          {VIEW_NOTES[status] && books && books.length > 0 && (
            <p className="px-6 pt-3 text-sm text-stone-600 dark:text-stone-300">
              {VIEW_NOTES[status]}
            </p>
          )}
          {books && books.length > 0 ? (
            view?.layout === 'list' ? (
              <BookList {...shelf} />
            ) : (
              <BookGrid {...shelf} />
            )
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
              {!books || !folder ? (
                <p className="text-lg font-medium">Loading…</p>
              ) : folder.access === 'none' ? (
                <>
                  <p className="text-lg font-medium">Choose your library folder</p>
                  <p className="max-w-sm text-sm text-stone-500 dark:text-stone-400">
                    Yuga Reader reads the EPUB and PDF books in a folder and its subfolders, where
                    they are. Nothing is copied.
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
                  <p className="text-lg font-medium">
                    {scanned ? 'No books found' : 'No books yet'}
                  </p>
                  {folder.access === 'granted' && (
                    <p className="text-sm text-stone-500 dark:text-stone-400">
                      {scanned
                        ? `Add EPUB or PDF files to “${folder.folder?.name}”, then rescan.`
                        : `Yuga Reader looks for books in “${folder.folder?.name}” only when you ask it to.`}
                    </p>
                  )}
                  {folder.access === 'granted' && !scanned && (
                    <button
                      type="button"
                      onClick={() => void rescan()}
                      className={primaryButtonClass}
                    >
                      Scan for books
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {/* In the row with the collections pane, which then stays below the header to the end. */}
          <footer className="mt-auto px-6 py-3 text-xs text-stone-500 dark:text-stone-400">
            {info ? `${info.kind} · ${info.os} · core ${info.coreVersion}` : 'Loading…'}
          </footer>
        </main>
      </div>

      <ToastRegion bottom={selecting ? selectionBarHeight : 0}>
        {scanToast && (
          <Toast
            onClose={scan.status === 'scanning' ? undefined : () => dismissScan(scan)}
            autoHideMs={scanToast.lasting ? undefined : TOAST_MS}
          >
            <ScanStatus scan={scan} />
          </Toast>
        )}
        {calibreSummary && (
          <Toast
            onClose={() => setCalibreSummary(null)}
            autoHideMs={calibreNeedsReading(calibreSummary) ? undefined : TOAST_MS}
          >
            <CalibreImportSummaryView summary={calibreSummary} />
          </Toast>
        )}
        {synced && (
          <Toast onClose={() => setSynced(null)} autoHideMs={synced.problem ? undefined : TOAST_MS}>
            <p className="py-1 text-sm">{synced.text}</p>
          </Toast>
        )}
        {exported && (
          <Toast
            onClose={() => setExported(null)}
            autoHideMs={exported.problem ? undefined : TOAST_MS}
          >
            <p className="py-1 text-sm">{exported.text}</p>
          </Toast>
        )}
      </ToastRegion>

      {selecting && (
        <SelectionBar
          onHeight={setSelectionBarHeight}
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
      {syncFolderDialog && <SyncFolderDialog onClose={() => setSyncFolderDialog(false)} />}
      {collectionDialog && (
        <CollectionDialog
          {...collectionDialog}
          onClose={(show) => {
            setCollectionDialog(null);
            if (show !== undefined) changeView({ collection: show });
          }}
        />
      )}
    </div>
  );
}

const SORT_LABELS: Record<BookSort, string> = {
  added: 'Recently added',
  title: 'Title',
  author: 'Author',
  recent: 'Recently read',
};

const FORMAT_LABELS: Record<BookFormat, string> = { epub: 'EPUB books', pdf: 'PDF books' };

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
    'Removed books are ignored by Yuga Reader, though their files stay in the folder. Select books to restore them.',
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
  onSearch,
  onChange,
  selecting,
  onSelecting,
  duplicates,
}: {
  view: LibraryView;
  search: string;
  onSearch: (search: string) => void;
  onChange: (change: Partial<LibraryView>) => void;
  selecting: boolean;
  onSelecting: () => void;
  /** How many books look like duplicates, for the Show menu. */
  duplicates: number;
}) {
  const statusLabel = view.format
    ? FORMAT_LABELS[view.format]
    : view.status === 'duplicates' && duplicates
      ? `${STATUS_LABELS.duplicates} (${duplicates.toLocaleString()})`
      : STATUS_LABELS[view.status];
  return (
    <div role="search" className="flex items-center gap-2 px-6 pt-3">
      <div className="relative min-w-0 flex-1">
        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 h-4 w-4 -translate-y-1/2 text-stone-500 dark:text-stone-400" />
        <input
          type="search"
          aria-label="Search library"
          placeholder="Search books"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onSearch('')}
          className={`${fieldClass} w-full py-1.5 pl-8`}
        />
      </div>
      <PickerButton icon={<SortIcon />} label="Sort" shown={SORT_LABELS[view.sort]}>
        <select
          aria-label="Sort"
          value={view.sort}
          onChange={(e) => onChange({ sort: e.target.value as BookSort })}
          className={pickerClass}
        >
          {Object.entries(SORT_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </PickerButton>
      <PickerButton
        icon={<FilterIcon />}
        label="Show"
        shown={statusLabel}
        // Some books are hidden: say so on the icon too.
        marked={view.status !== 'all' || view.format !== null}
      >
        <select
          aria-label="Show"
          // One choice: a format shows all of its books.
          value={view.format ? `format:${view.format}` : view.status}
          onChange={(e) => {
            const value = e.target.value;
            onChange(
              value.startsWith('format:')
                ? { status: 'all', format: value.slice('format:'.length) as BookFormat }
                : { status: value as BookStatusFilter, format: null },
            );
          }}
          className={pickerClass}
        >
          {(['all', 'unread', 'reading', 'finished'] as const).map((value) => (
            <option key={value} value={value}>
              {STATUS_LABELS[value]}
            </option>
          ))}
          <optgroup label="Format">
            {(['epub', 'pdf'] as const).map((format) => (
              <option key={format} value={`format:${format}`}>
                {FORMAT_LABELS[format]}
              </option>
            ))}
          </optgroup>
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
      </PickerButton>
      <div role="group" aria-label="Layout" className="flex shrink-0">
        {(
          [
            ['grid', 'Thumbnail view', <GridIcon key="grid" />],
            ['list', 'Details view', <ListIcon key="list" />],
          ] as const
        ).map(([layout, label, icon]) => (
          <button
            key={layout}
            type="button"
            aria-label={label}
            title={label}
            aria-pressed={view.layout === layout}
            onClick={() => onChange({ layout })}
            className={`${toolButtonClass} aria-pressed:bg-stone-100 dark:aria-pressed:bg-stone-800 ${
              layout === 'grid' ? 'rounded-r-none' : '-ml-px rounded-l-none'
            }`}
          >
            {icon}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-pressed={selecting}
        onClick={onSelecting}
        className={`${toolButtonClass} shrink-0 aria-pressed:bg-stone-100 dark:aria-pressed:bg-stone-800`}
      >
        <SelectIcon />
        <span className={toolLabel}>Select</span>
      </button>
    </div>
  );
}

/** The system's own picker, invisible over a button showing its icon and choice. */
const pickerClass = 'absolute inset-0 h-full w-full cursor-pointer appearance-none opacity-0';

function PickerButton({
  icon,
  label,
  shown,
  marked = false,
  children,
}: {
  icon: ReactNode;
  label: string;
  /** The current choice, beside the icon on wider screens. */
  shown: string;
  marked?: boolean;
  /** The <select>, named `label`. */
  children: ReactNode;
}) {
  return (
    <div
      title={`${label}: ${shown}`}
      className={`${toolButtonClass} relative shrink-0 hover:bg-stone-100 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-stone-500 dark:hover:bg-stone-800`}
    >
      {icon}
      <span aria-hidden="true" className={`${toolLabel} whitespace-nowrap`}>
        {shown}
      </span>
      {marked && (
        <span
          aria-hidden="true"
          className="absolute top-1 right-1 h-2 w-2 rounded-full bg-stone-900 dark:bg-stone-100"
        />
      )}
      {children}
    </div>
  );
}

/** Scan results already shown, by their state; kept while the app runs. */
const dismissedScans = new WeakSet<ScanState>();

/** Whether a Calibre import's summary has more to say than that it worked. */
const calibreNeedsReading = (s: CalibreImportSummary) =>
  !!s.stopped || s.notInLibrary > 0 || s.failedCovers.length > 0;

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
          ? `Scan stopped${parts.length ? `: ${parts.join(' · ')}` : ''}. Click Rescan to finish.`
          : parts.length
            ? `${parts.join(' · ')}.`
            : 'Library is up to date.'}
      </p>
      {duplicates.length > 0 && <DuplicateFiles duplicates={duplicates} />}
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

/**
 * The extra copies a scan left out, and deleting them from the disk: only
 * exact copies, after asking. The book's own file always stays.
 */
const copies = (n: number) => (n === 1 ? '1 copy' : `${n.toLocaleString()} copies`);

function DuplicateFiles({ duplicates }: { duplicates: DuplicateFile[] }) {
  const library = useLibrary();
  const exact = duplicates.filter((d) => d.exact);
  const [step, setStep] = useState<'ask' | 'asking' | 'deleting' | 'done'>('ask');
  const [result, setResult] = useState<{ text: string; problem?: true } | null>(null);
  const canDelete = library.canDeleteBooks && exact.length > 0;

  async function remove() {
    setStep('deleting');
    try {
      const { deleted, failed } = await library.deleteDuplicateFiles(exact);
      const [first] = failed;
      setResult({
        text: [
          deleted && `Deleted ${copies(deleted)}.`,
          first &&
            `Couldn’t delete ${first.path}${failed.length > 1 ? ` and ${failed.length - 1} more` : ''}: ${first.reason}`,
        ]
          .filter(Boolean)
          .join(' '),
        ...(failed.length ? { problem: true as const } : {}),
      });
    } catch (e) {
      setResult({ text: e instanceof Error ? e.message : String(e), problem: true });
    }
    setStep('done');
  }

  return (
    <div className="mt-1 flex flex-col gap-2 text-xs">
      <details>
        <summary className="cursor-pointer">Duplicate files</summary>
        <ul className="mt-1">
          {duplicates.map((d) => (
            <li key={d.ref}>{d.path}</li>
          ))}
        </ul>
      </details>
      {canDelete && step === 'ask' && (
        <button
          type="button"
          onClick={() => setStep('asking')}
          className={`${buttonClass} self-start text-red-700 dark:text-red-400`}
        >
          Delete {exact.length === 1 ? 'the copy' : `${exact.length.toLocaleString()} copies`} from
          disk…
        </button>
      )}
      {(step === 'asking' || step === 'deleting') && (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            Delete{' '}
            {exact.length === 1 ? 'this copy' : `these ${exact.length.toLocaleString()} copies`}{' '}
            from the library folder for good? Each is the same file as a book in the library, which
            keeps its own file. This can’t be undone.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={step === 'deleting'}
              onClick={() => void remove()}
              className="rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50"
            >
              {step === 'deleting' ? 'Deleting…' : 'Delete'}
            </button>
            <button
              type="button"
              disabled={step === 'deleting'}
              onClick={() => setStep('ask')}
              className={buttonClass}
            >
              Keep them
            </button>
          </div>
        </div>
      )}
      {result && (
        <p
          aria-live="polite"
          className={`text-sm ${result.problem ? 'text-red-700 dark:text-red-400' : ''}`}
        >
          {result.text}
        </p>
      )}
    </div>
  );
}

/** What a round of sync did, for its toast. */
function syncSummary({ sent, received }: SyncResult): string {
  const changes = (n: number) => (n === 1 ? '1 change' : `${n} changes`);
  if (!sent && !received) return 'Synced: everything was up to date.';
  return `Synced: ${[sent && `${changes(sent)} sent`, received && `${changes(received)} received`]
    .filter(Boolean)
    .join(', ')}.`;
}
