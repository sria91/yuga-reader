import {
  cfiStart,
  cfiWithin,
  createReader,
  defaultReaderSettings,
  findPage,
  normalizeSettings,
  pageName,
  stepZoom,
  THEMES,
  type HighlightStyle,
  type OpenedBook,
  type ReaderController,
  type ReaderSettings,
  type RelocateEvent,
  type TextSelection,
  type TocItem,
} from '@yuga/reader';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { bookFile, bookMarkdown } from '../../library/annotationExport.ts';
import type { Annotation } from '../../library/annotations.ts';
import { uuidv7 } from '../../library/ids.ts';
import { formatDuration, type BookStats } from '../../library/readingStats.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { AnnotationsPanel, BookmarkIcon, HighlightToolbar, NoteDialog } from './Annotations.tsx';
import { BackIcon, ContentsIcon, NotesIcon } from './HeaderIcons.tsx';
import { LinkDialog } from './LinkDialog.tsx';
import { ReadAloudBar, SpeakerIcon } from './ReadAloudBar.tsx';
import { SearchIcon, SearchPanel } from './SearchPanel.tsx';
import { noSearch, type SearchState } from './searchState.ts';
import { SettingsPanel } from './SettingsPanel.tsx';
import { TocPanel } from './TocPanel.tsx';
import { createReadingTimer, type ReadingTimer } from './readingTimer.ts';
import { useReadAloud } from './useReadAloud.ts';
import { useBack } from '../../components/useBack.ts';

const SAVE_DELAY_MS = 500;
/** How often the reading time is saved while reading, so a crash loses little. */
const TIME_SAVE_MS = 30_000;
/** Longer text is a passage, not a word or phrase to look up. */
const LOOK_UP_MAX_CHARS = 100;
/** As MAX_TEXT_CHARS in tauri-plugin-text-services. */
const TRANSLATE_MAX_CHARS = 5_000;
const touchScreen = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
const fits = (text: string, max: number) => {
  const length = text.trim().length;
  return length > 0 && length <= max;
};

type Status = { kind: 'loading' } | { kind: 'ready' } | { kind: 'error'; message: string };

/** The reader draws highlights; bookmarks are only listed. */
const highlightsOf = (list: Annotation[]) =>
  list.flatMap((a) =>
    a.kind === 'highlight' && a.style
      ? [{ id: a.id, cfi: a.cfi, text: a.text, style: a.style }]
      : [],
  );

/** Whether a bookmark is on the page `page` (a range CFI) shows. */
function onPage(bookmark: Annotation, page: RelocateEvent['cfi']): boolean {
  try {
    return cfiWithin(bookmark.cfi, page);
  } catch {
    return false;
  }
}

export function ReaderScreen({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  useBack(onClose, 'screen');
  const library = useLibrary();
  const platform = usePlatform();
  const container = useRef<HTMLDivElement>(null);
  const controller = useRef<ReaderController | null>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [title, setTitle] = useState('');
  const [toc, setToc] = useState<TocItem[]>([]);
  const [opened, setOpened] = useState<OpenedBook | null>(null);
  const [pageAsked, setPageAsked] = useState(false);
  const fixedPages = opened?.layout === 'fixed';
  const [location, setLocation] = useState<RelocateEvent | null>(null);
  const [panel, setPanel] = useState<'toc' | 'settings' | 'notes' | 'search' | null>(null);
  const [search, setSearch] = useState<SearchState>(noSearch);
  // Bumped by each search and by clearing, so an older run stops updating.
  const searchRun = useRef(0);
  const [annotations, setAnnotationList] = useState<Annotation[]>([]);
  const annotationsRef = useRef<Annotation[]>([]);
  // Text selected in the book, or a highlight tapped: the toolbar is for it.
  const [selection, setSelection] = useState<TextSelection | null>(null);
  // A tapped passage's highlights: one per style it has.
  const [tapped, setTapped] = useState<{
    group: Annotation[];
    rect: TextSelection['rect'];
  } | null>(null);
  const [noteFor, setNoteFor] = useState<{
    quote: string;
    note: string;
    save: (note: string) => Promise<void>;
  } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // A passing word that something worked ("Copied"): it goes by itself.
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3000);
    return () => clearTimeout(timer);
  }, [notice]);
  const main = useRef<HTMLElement>(null);
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [settings, setSettings] = useState<ReaderSettings>(defaultReaderSettings);
  const [link, setLink] = useState<string | null>(null);
  const readAloud = useReadAloud(controller, platform.speech, settings.speechRate, setProblem);
  const readingTimer = useRef<ReadingTimer | null>(null);
  const [bookStats, setBookStats] = useState<BookStats | null>(null);
  const settingsSave = useRef<{
    timer?: ReturnType<typeof setTimeout>;
    pending?: ReaderSettings | undefined;
  }>({});

  const flushSettings = () => {
    const s = settingsSave.current;
    clearTimeout(s.timer);
    if (!s.pending) return;
    const value = s.pending;
    s.pending = undefined;
    void library.saveReaderSettings(value).catch((e) => console.error(e));
  };

  const showAnnotations = (list: Annotation[]) => {
    annotationsRef.current = list;
    setAnnotationList(list);
    controller.current?.setAnnotations(highlightsOf(list));
  };

  /** Runs an annotation change, then shows the book's annotations as saved. */
  const annotate = (change: () => Promise<unknown>) => {
    setProblem(null);
    return change()
      .then(() => library.annotations.list(bookId))
      .then(showAnnotations)
      .catch((e: unknown) => {
        setProblem(e instanceof Error ? e.message : String(e));
        throw e;
      });
  };

  const closeToolbar = () => {
    controller.current?.clearSelection();
    setSelection(null);
    setTapped(null);
  };

  /** This book's annotations, saved or shared as a file, or copied. */
  const exportNotes = async (how: 'markdown' | 'json' | 'copy') => {
    setProblem(null);
    try {
      const [found] = await library.annotations.exportable(bookId);
      if (!found) return;
      // Pages as the PDF numbers them, known while it is open.
      const book = opened?.pageLabels ? { ...found, pageLabels: opened.pageLabels } : found;
      if (how === 'copy') {
        await navigator.clipboard.writeText(bookMarkdown(book));
        setNotice('Copied as Markdown');
      } else if (await platform.exportFile(bookFile(book, how))) {
        setNotice(`Exported as ${how === 'markdown' ? 'Markdown' : 'JSON'}`);
      }
    } catch (e) {
      setProblem(`Could not export: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => setProblem('Could not copy the text.'));
    closeToolbar();
  };

  /** Look up or Translate, by the system's service or an online one. */
  const textService = (service: 'lookUp' | 'translate', text: string) => {
    closeToolbar();
    setProblem(null);
    platform[service](text).catch((e: unknown) =>
      setProblem(
        `Could not ${service === 'lookUp' ? 'look up' : 'translate'} the text: ${
          e instanceof Error ? e.message : String(e)
        }`,
      ),
    );
  };

  const highlightSelection = (style: HighlightStyle, note?: string) => {
    const s = selection;
    if (!s) return Promise.resolve();
    closeToolbar();
    // This passage has the style already: nothing to add.
    const same = annotationsRef.current.find(
      (a) => a.kind === 'highlight' && a.cfi === s.cfi && a.style === style,
    );
    if (same && !note) return Promise.resolve();
    return annotate(() =>
      library.annotations.addHighlight(bookId, {
        cfi: s.cfi,
        text: s.text,
        style,
        note: note ?? null,
      }),
    );
  };

  /**
   * Adds the style to the tapped passage, or takes it off if it has it. The
   * note stays with the passage while it has any style left.
   */
  const toggleStyle = (group: Annotation[], style: HighlightStyle) => {
    const [first] = group;
    if (!first) return;
    const layer = group.find((a) => a.style === style);
    void annotate(async () => {
      if (!layer) {
        await library.annotations.addHighlight(bookId, {
          cfi: first.cfi,
          text: first.text,
          style,
          note: null,
        });
        return;
      }
      await library.annotations.remove(layer.id);
      const rest = group.filter((a) => a !== layer);
      if (layer.note && rest[0] && !rest.some((a) => a.note)) {
        await library.annotations.update(rest[0].id, { note: layer.note });
      }
    }).catch(() => {});
  };

  const runSearch = async (query: string) => {
    const reader = controller.current;
    if (!reader) return;
    const run = ++searchRun.current;
    setSearch({ query, progress: 0, groups: [], count: 0 });
    try {
      for await (const update of reader.search(query)) {
        if (run !== searchRun.current) return;
        if (update.kind === 'progress') {
          setSearch((s) => ({ ...s, progress: update.fraction }));
        } else {
          setSearch((s) => ({
            ...s,
            groups: [...s.groups, { chapter: update.chapter, matches: update.matches }],
            count: s.count + update.matches.length,
          }));
        }
      }
    } finally {
      if (run === searchRun.current) setSearch((s) => ({ ...s, progress: null }));
    }
  };

  const clearSearch = () => {
    searchRun.current++;
    controller.current?.clearSearch();
    setSearch(noSearch);
  };

  const pageBookmark = location
    ? annotations.find((a) => a.kind === 'bookmark' && onPage(a, location.cfi))
    : undefined;

  const toggleBookmark = () => {
    if (!location) return;
    void annotate(() =>
      pageBookmark
        ? library.annotations.remove(pageBookmark.id)
        : library.annotations.addBookmark(bookId, {
            cfi: cfiStart(location.cfi),
            text: location.text ?? '',
          }),
    ).catch(() => {});
  };

  useEffect(() => {
    const el = main.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setBounds({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  /** One zoom step in or out, from the zoom shown when it was fitted. */
  const zoomBy = (step: 1 | -1) =>
    changeSettings({
      pageZoom: stepZoom(settings.pageZoom, step, controller.current?.zoom() ?? 100),
    });

  const changeSettings = (patch: Partial<ReaderSettings>) => {
    const next = normalizeSettings({ ...settings, ...patch });
    setSettings(next);
    controller.current?.applySettings(next);
    settingsSave.current.pending = next;
    clearTimeout(settingsSave.current.timer);
    settingsSave.current.timer = setTimeout(flushSettings, SAVE_DELAY_MS);
  };

  useEffect(() => {
    let cancelled = false;
    let reader: ReaderController | null = null;
    let pending: RelocateEvent | null = null;
    let shownPage: RelocateEvent['cfi'] | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      clearTimeout(timer);
      if (!pending) return;
      const { cfi, fraction } = pending;
      pending = null;
      void library
        .saveReadingPosition(bookId, { cfi, fraction })
        .then(() => library.stats.book(bookId))
        .then((stats) => !cancelled && setBookStats(stats))
        .catch((e) => console.error(e));
    };

    // Reading time: counted from the first page shown, idle spells left out.
    const time = createReadingTimer({
      bookId,
      newId: uuidv7,
      save: (session) => void library.stats.record(session).catch((e) => console.error(e)),
    });
    readingTimer.current = time;
    const saveTime = setInterval(time.flush, TIME_SAVE_MS);
    // Before the first page shows, nothing is being read.
    const active = () => {
      if (shownPage) time.activity();
    };

    // Mobile OSes may kill a backgrounded app without warning: save when hidden.
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flush();
        time.pause();
      } else {
        active();
      }
    };
    const onPageHide = () => {
      flush();
      time.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('keydown', active);
    window.addEventListener('pointerdown', active);

    (async () => {
      const [book, state, bytes, saved, list, stats] = await Promise.all([
        library.getBook(bookId),
        library.getReadingState(bookId),
        library.readBookBytes(bookId),
        library.getReaderSettings(),
        library.annotations.list(bookId),
        library.stats.book(bookId),
      ]);
      if (cancelled || !container.current) return;
      setTitle(book?.title ?? '');
      setBookStats(stats);
      setSettings(saved);
      reader = await createReader(container.current);
      if (cancelled) return reader.destroy();
      controller.current = reader;
      reader.on('relocate', (e) => {
        setLocation(e);
        // The toolbar's text has left the screen. Only if the page changed:
        // on a touch screen every touch ends with a relocate, to snap the
        // page into place, also the long press that selects text.
        if (e.cfi !== shownPage) {
          setSelection(null);
          setTapped(null);
        }
        shownPage = e.cfi;
        time.activity(e.fraction);
        pending = e;
        clearTimeout(timer);
        timer = setTimeout(flush, SAVE_DELAY_MS);
      });
      reader.on('error', (e) => console.warn('Reader:', e.message));
      reader.on('external-link', setLink);
      reader.on('selection', (s) => {
        active();
        setSelection(s);
        if (s) setTapped(null);
      });
      reader.on('annotation-click', (ids, rect) => {
        const group = annotationsRef.current.filter((a) => ids.includes(a.id));
        if (group.length) setTapped({ group, rect });
      });
      // The reader found a highlight's text elsewhere: keep where.
      reader.on('annotation-moved', (id, cfi) => {
        void library.annotations
          .update(id, { cfi })
          .then(() => library.annotations.list(bookId))
          .then((saved) => {
            annotationsRef.current = saved;
            setAnnotationList(saved);
          })
          .catch((e) => console.error(e));
      });
      annotationsRef.current = list;
      setAnnotationList(list);
      reader.setAnnotations(highlightsOf(list));
      // Before open, so the first page renders with the reader's settings.
      reader.applySettings(saved);
      const result = await reader.open(
        bytes,
        state?.cfi ? { startAt: state.cfi as never } : undefined,
      );
      if (cancelled) return;
      setToc(result.toc);
      setOpened(result);
      if (result.noText) setNotice('This PDF has no text to search or read aloud.');
      setStatus({ kind: 'ready' });
    })().catch((e: unknown) => {
      if (!cancelled)
        setStatus({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    });

    return () => {
      cancelled = true;
      flush();
      flushSettings();
      clearInterval(saveTime);
      time.pause();
      readingTimer.current = null;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('keydown', active);
      window.removeEventListener('pointerdown', active);
      reader?.destroy();
      controller.current = null;
    };
    // flushSettings only reads refs; re-running this effect for it would reopen the book.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library, bookId]);

  // Listening counts as reading: it keeps the timer going between page turns.
  const listening = readAloud.status === 'playing';
  useEffect(() => {
    if (!listening) return;
    readingTimer.current?.activity();
    const beat = setInterval(() => readingTimer.current?.activity(), TIME_SAVE_MS);
    return () => clearInterval(beat);
  }, [listening]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'f') {
        if (link || noteFor || !controller.current) return;
        e.preventDefault();
        setPanel('search');
        return;
      }
      if (panel || link || noteFor || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        void controller.current?.next();
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        void controller.current?.prev();
      } else if (fixedPages && (e.key === '+' || e.key === '=' || e.key === '-')) {
        e.preventDefault();
        zoomBy(e.key === '-' ? -1 : 1);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const percent = location ? Math.round(location.fraction * 100) : null;
  const pages = opened?.format === 'pdf' ? (opened.pages ?? 0) : 0;
  const labels = opened?.pageLabels;
  /** "Page xii (14 of 340)" where the PDF numbers its pages otherwise, else "Page 14 of 340". */
  const pageText = (page: number) =>
    labels ? `Page ${pageName(page, labels)} (${page} of ${pages})` : `Page ${page} of ${pages}`;
  // Chrome follows the reading theme; hovers and borders derive from the text colour.
  const theme = THEMES[settings.theme];
  const buttonClass =
    'shrink-0 rounded-md px-2.5 py-2 text-sm font-medium sm:px-3 hover:bg-current/10 disabled:opacity-40 aria-expanded:bg-current/10';

  return (
    <div
      data-theme={settings.theme}
      style={
        {
          background: theme.background,
          color: theme.text,
          colorScheme: settings.theme === 'dark' ? 'dark' : 'light',
          '--reader-bg': theme.background,
          '--menu-bg': theme.background,
        } as CSSProperties
      }
      className="flex h-dvh flex-col pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)]"
    >
      {/* On phones the buttons are icons only, so the header fits on one row. */}
      <header className="flex items-center gap-0.5 border-b border-current/15 px-1 py-2 sm:gap-2 sm:px-2">
        <button
          type="button"
          className={`${buttonClass} inline-flex items-center gap-1`}
          onClick={onClose}
        >
          <BackIcon className="h-4 w-4 max-sm:h-5 max-sm:w-5" />
          <span className="sr-only sm:not-sr-only">Library</span>
        </button>
        <h1 className="min-w-0 flex-1 truncate text-center text-sm font-medium">{title}</h1>
        <button
          type="button"
          className={buttonClass}
          disabled={toc.length === 0}
          aria-expanded={panel === 'toc'}
          onClick={() => setPanel((p) => (p === 'toc' ? null : 'toc'))}
        >
          <ContentsIcon className="h-5 w-5 sm:hidden" />
          <span className="sr-only sm:not-sr-only">Contents</span>
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={!location}
          aria-label="Bookmark this page"
          aria-pressed={Boolean(pageBookmark)}
          onClick={toggleBookmark}
        >
          <BookmarkIcon filled={Boolean(pageBookmark)} />
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          aria-label="Search in book"
          aria-keyshortcuts="Meta+F Control+F"
          aria-expanded={panel === 'search'}
          onClick={() => setPanel((p) => (p === 'search' ? null : 'search'))}
        >
          <SearchIcon />
        </button>
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          aria-expanded={panel === 'notes'}
          onClick={() => setPanel((p) => (p === 'notes' ? null : 'notes'))}
        >
          <NotesIcon className="h-5 w-5 sm:hidden" />
          <span className="sr-only sm:not-sr-only">Notes</span>
        </button>
        <button
          type="button"
          className={buttonClass}
          aria-label="Reading settings"
          aria-expanded={panel === 'settings'}
          onClick={() => setPanel((p) => (p === 'settings' ? null : 'settings'))}
        >
          Aa
        </button>
      </header>

      <main ref={main} className="relative min-h-0 flex-1">
        <div ref={container} className="absolute inset-0" data-testid="reader-view" />
        {status.kind === 'loading' && (
          <p className="absolute inset-0 flex items-center justify-center text-sm opacity-70">
            Opening…
          </p>
        )}
        {status.kind === 'error' && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 p-8 text-center"
          >
            <p className="font-medium">This book could not be opened</p>
            <p className="text-sm opacity-70">{status.message}</p>
          </div>
        )}
        {panel === 'toc' && (
          <TocPanel
            items={toc}
            stats={bookStats}
            currentHref={location?.tocItem?.href}
            onSelect={(href) => {
              setPanel(null);
              void controller.current?.goTo(href);
            }}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === 'settings' && (
          <SettingsPanel
            settings={settings}
            book={opened}
            onChange={changeSettings}
            onZoom={zoomBy}
            onClose={() => setPanel(null)}
          />
        )}
        {link && (
          <LinkDialog url={link} onOpen={platform.openExternal} onClose={() => setLink(null)} />
        )}
        {panel === 'notes' && (
          <AnnotationsPanel
            annotations={annotations}
            onSelect={(a) => {
              setPanel(null);
              void controller.current?.goTo(a.cfi);
            }}
            onDelete={(group) =>
              void annotate(async () => {
                for (const a of group) await library.annotations.remove(a.id);
              }).catch(() => {})
            }
            onExport={(how) => void exportNotes(how)}
            onClose={() => setPanel(null)}
          />
        )}
        {panel === 'search' && (
          <SearchPanel
            search={search}
            onSearch={(query) => void runSearch(query)}
            onSelect={(match) => {
              setPanel(null);
              void controller.current?.goTo(match.cfi);
            }}
            onClear={clearSearch}
            onClose={() => setPanel(null)}
          />
        )}
        {selection && !noteFor && (
          <HighlightToolbar
            rect={selection.rect}
            bounds={bounds}
            current={null}
            // Touch screens show their own menu by a selection: keep clear of it.
            docked={touchScreen}
            onStyle={(style) => void highlightSelection(style).catch(() => {})}
            onNote={() => {
              const s = selection;
              setNoteFor({
                quote: s.text,
                note: '',
                save: (note) => highlightSelection('yellow', note),
              });
            }}
            onCopy={() => copy(selection.text)}
            onLookUp={
              fits(selection.text, LOOK_UP_MAX_CHARS)
                ? () => textService('lookUp', selection.text)
                : undefined
            }
            onTranslate={
              fits(selection.text, TRANSLATE_MAX_CHARS)
                ? () => textService('translate', selection.text)
                : undefined
            }
            onClose={closeToolbar}
          />
        )}
        {tapped && !selection && !noteFor && (
          <HighlightToolbar
            rect={tapped.rect}
            bounds={bounds}
            current={tapped.group.flatMap((a) => (a.style ? [a.style] : []))}
            onStyle={(style) => {
              setTapped(null);
              toggleStyle(tapped.group, style);
            }}
            onNote={() => {
              // The passage's note is on one of its highlights.
              const holder = tapped.group.find((a) => a.note) ?? tapped.group[0]!;
              const { id, text, note } = holder;
              setTapped(null);
              setNoteFor({
                quote: text,
                note: note ?? '',
                save: (n) => annotate(() => library.annotations.update(id, { note: n })),
              });
            }}
            onCopy={() => copy(tapped.group[0]!.text)}
            onLookUp={
              fits(tapped.group[0]!.text, LOOK_UP_MAX_CHARS)
                ? () => textService('lookUp', tapped.group[0]!.text)
                : undefined
            }
            onTranslate={
              fits(tapped.group[0]!.text, TRANSLATE_MAX_CHARS)
                ? () => textService('translate', tapped.group[0]!.text)
                : undefined
            }
            onDelete={() => {
              const ids = tapped.group.map((a) => a.id);
              setTapped(null);
              void annotate(async () => {
                for (const id of ids) await library.annotations.remove(id);
              }).catch(() => {});
            }}
            onClose={() => setTapped(null)}
          />
        )}
        {noteFor && (
          <NoteDialog
            quote={noteFor.quote}
            note={noteFor.note}
            onSave={noteFor.save}
            onClose={() => setNoteFor(null)}
          />
        )}
        {readAloud.status !== 'idle' && (
          <ReadAloudBar
            status={readAloud.status}
            rate={settings.speechRate}
            onPause={readAloud.pause}
            onResume={readAloud.resume}
            onPrev={readAloud.prev}
            onNext={readAloud.next}
            onRate={(speechRate) => changeSettings({ speechRate })}
            onStop={readAloud.stop}
          />
        )}
        {notice && !problem && (
          <p
            role="status"
            className="absolute inset-x-4 bottom-3 z-20 mx-auto w-fit rounded-md bg-stone-800 px-3 py-2 text-sm text-white shadow"
          >
            {notice}
          </p>
        )}
        {problem && (
          <p
            role="alert"
            className="absolute inset-x-4 bottom-3 z-20 rounded-md bg-red-700 px-3 py-2 text-sm text-white shadow"
          >
            {problem}
          </p>
        )}
      </main>

      <footer className="flex items-center gap-2 border-t border-current/15 px-2 py-1">
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          onClick={() => void controller.current?.prev()}
        >
          Previous
        </button>
        {pageAsked ? (
          <form
            className="flex min-w-0 flex-1 items-center justify-center gap-2 text-xs"
            onSubmit={(e) => {
              e.preventDefault();
              const asked = String(new FormData(e.currentTarget).get('page') ?? '');
              const page = findPage(asked, pages, labels);
              if (page === null) {
                setNotice(`There is no page “${asked.trim()}” in this book.`);
                return;
              }
              setPageAsked(false);
              void controller.current?.goToPage(page);
            }}
          >
            <label className="flex items-center gap-1.5">
              Go to page
              <input
                name="page"
                type="text"
                // Printed page names can be roman numerals: numbers only if there are none.
                inputMode={labels ? 'text' : 'numeric'}
                autoComplete="off"
                required
                autoFocus
                defaultValue={location?.page ? pageName(location.page, labels) : ''}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setPageAsked(false);
                  }
                }}
                className="w-16 rounded border border-current/30 bg-transparent px-1.5 py-0.5 tabular-nums"
              />
            </label>
            <span className="opacity-70">{labels ? `(${pages} pages)` : `of ${pages}`}</span>
            <button type="submit" className="rounded px-2 py-0.5 font-medium hover:bg-current/10">
              Go
            </button>
          </form>
        ) : (
          <p className="min-w-0 flex-1 truncate text-center text-xs opacity-70" aria-live="polite">
            {location?.tocItem?.label}
            {pages > 0 && location?.page && (
              <>
                {location.tocItem?.label && ' · '}
                <button
                  type="button"
                  className="rounded px-1 underline-offset-2 hover:underline"
                  aria-label={`${pageText(location.page)}: go to page`}
                  onClick={() => setPageAsked(true)}
                >
                  {pageText(location.page)}
                </button>
              </>
            )}
            {percent !== null && <span data-testid="reader-progress"> · {percent}%</span>}
            {bookStats?.leftS != null && (
              <span data-testid="reader-time-left"> · {formatDuration(bookStats.leftS)} left</span>
            )}
          </p>
        )}
        {readAloud.available && (
          <button
            type="button"
            className={buttonClass}
            disabled={status.kind !== 'ready' || opened?.noText}
            aria-label="Read aloud"
            aria-pressed={readAloud.status !== 'idle'}
            onClick={readAloud.status === 'idle' ? readAloud.start : readAloud.stop}
          >
            <SpeakerIcon />
          </button>
        )}
        <button
          type="button"
          className={buttonClass}
          disabled={status.kind !== 'ready'}
          onClick={() => void controller.current?.next()}
        >
          Next
        </button>
      </footer>
    </div>
  );
}
