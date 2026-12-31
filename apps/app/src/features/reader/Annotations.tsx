import {
  HIGHLIGHT_COLOURS,
  HIGHLIGHT_STYLES,
  type HighlightStyle,
  type TextSelection,
} from '@yuga/reader';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { Annotation } from '../../library/annotations.ts';
import { byPassage } from '../../library/passages.ts';
import { Menu } from '../../components/Menu.tsx';
import { toolbarPosition } from './toolbarPosition.ts';
import { usePanel } from './usePanel.ts';
import { useBack } from '../../components/useBack.ts';

const STYLE_LABELS: Record<HighlightStyle, string> = {
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  pink: 'Pink',
  underline: 'Underline',
};

const toolButton =
  'rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-current/10 aria-pressed:bg-current/15';

/** A bookmark ribbon in the text's colour: outlined, or filled when `filled`. */
export function BookmarkIcon({
  filled,
  className = 'h-5 w-5',
}: {
  filled: boolean;
  className?: string;
}) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      className={className}
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinejoin="round"
    >
      <path d="M6.5 3.5h11a1 1 0 0 1 1 1v16l-6.5-4.5-6.5 4.5v-16a1 1 0 0 1 1-1z" />
    </svg>
  );
}

/** A highlight's colour as a swatch, or its underline. */
export function StyleSwatch({ style }: { style: HighlightStyle }) {
  return style === 'underline' ? (
    <span
      aria-hidden
      className="inline-block h-4 w-4 border-b-2 text-center text-xs leading-3 font-semibold"
      style={{ borderColor: HIGHLIGHT_COLOURS.underline }}
    >
      U
    </span>
  ) : (
    <span
      aria-hidden
      className="inline-block h-4 w-4 rounded-full border border-current/20"
      style={{ background: HIGHLIGHT_COLOURS[style] }}
    />
  );
}

/**
 * The bar by selected text or a tapped highlight: a style for it, a note,
 * copying its text, looking it up or translating it, and for a highlight
 * already made, deleting it. It never takes focus, which would clear the
 * book's selection on some platforms.
 */
export function HighlightToolbar({
  rect,
  bounds,
  current,
  docked = false,
  onStyle,
  onNote,
  onCopy,
  onLookUp,
  onTranslate,
  onDelete,
  onClose,
}: {
  rect: TextSelection['rect'];
  /** The reader's size, to keep the bar on screen. */
  bounds: { width: number; height: number };
  /** The passage's styles, if it is highlighted already; each one toggles. */
  current: HighlightStyle[] | null;
  /** At the reader's bottom (or top), not by the text: see toolbarPosition. */
  docked?: boolean;
  onStyle: (style: HighlightStyle) => void;
  onNote: () => void;
  onCopy: () => void;
  /** Left out for text too long to look up, or to translate. */
  onLookUp?: (() => void) | undefined;
  onTranslate?: (() => void) | undefined;
  onDelete?: () => void;
  onClose: () => void;
}) {
  useBack(onClose);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Its size as laid out: on a narrow screen it wraps onto two rows.
  const bar = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 480, height: 44 });
  useLayoutEffect(() => {
    const el = bar.current;
    if (el && el.offsetWidth > 0) setSize({ width: el.offsetWidth, height: el.offsetHeight });
  }, [bounds.width, onDelete, onLookUp, onTranslate]);

  const { top, left } = toolbarPosition(rect, bounds, size, docked);

  return (
    <div
      ref={bar}
      role="toolbar"
      aria-label={current ? 'Highlight' : 'Selected text'}
      style={{ top, left, maxWidth: `calc(100% - 16px)` }}
      className="absolute z-20 flex flex-wrap items-center gap-0.5 rounded-lg border border-current/15 bg-(--reader-bg) p-1 shadow-lg"
      // Keep the book's selection: pressing a button mustn't move focus.
      onPointerDown={(e) => e.preventDefault()}
    >
      {HIGHLIGHT_STYLES.map((style) => (
        <button
          key={style}
          type="button"
          className={`${toolButton} px-2`}
          aria-label={style === 'underline' ? 'Underline' : `${STYLE_LABELS[style]} highlight`}
          aria-pressed={current === null ? undefined : current.includes(style)}
          onClick={() => onStyle(style)}
        >
          <StyleSwatch style={style} />
        </button>
      ))}
      <span aria-hidden className="mx-1 h-5 border-l border-current/15" />
      <button type="button" className={toolButton} onClick={onNote}>
        Note
      </button>
      <button type="button" className={toolButton} onClick={onCopy}>
        Copy
      </button>
      {onLookUp && (
        <button type="button" className={toolButton} onClick={onLookUp}>
          Look up
        </button>
      )}
      {onTranslate && (
        <button type="button" className={toolButton} onClick={onTranslate}>
          Translate
        </button>
      )}
      {onDelete && (
        <button type="button" className={toolButton} onClick={onDelete}>
          Delete
        </button>
      )}
    </div>
  );
}

/** Writing or changing a highlight's note. */
export function NoteDialog({
  quote,
  note,
  onSave,
  onClose,
}: {
  quote: string;
  note: string;
  onSave: (note: string) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = usePanel<HTMLDivElement>(onClose);
  const titleId = useId();
  const [text, setText] = useState(note);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);

  return (
    <div className="absolute inset-0 z-30 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        className="absolute inset-0 bg-black/20"
        onClick={onClose}
      />
      <div
        ref={dialog}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex w-[28rem] max-w-full flex-col gap-3 rounded-lg border border-current/15 bg-(--reader-bg) p-4 shadow-xl"
      >
        <h2 id={titleId} className="font-semibold">
          {note ? 'Edit note' : 'Add a note'}
        </h2>
        <blockquote className="line-clamp-4 border-l-2 border-current/30 pl-3 text-sm italic opacity-80">
          {quote}
        </blockquote>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            onSave(text).then(onClose, (err: unknown) =>
              setError(err instanceof Error ? err.message : String(err)),
            );
          }}
        >
          <label className="flex flex-col gap-1 text-sm">
            Note
            <textarea
              ref={field}
              rows={5}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // ⌘/Ctrl+Enter saves, as in most note fields.
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  e.currentTarget.form?.requestSubmit();
                }
              }}
              className="rounded-md border border-current/20 bg-transparent px-2 py-1.5"
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="rounded-md px-3 py-2 text-sm font-medium hover:bg-current/10"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="rounded-md bg-current/10 px-3 py-2 text-sm font-semibold hover:bg-current/15"
            >
              Save
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** The book's bookmarks and highlights, in book order. */
export function AnnotationsPanel({
  annotations,
  onSelect,
  onDelete,
  onExport,
  onClose,
}: {
  annotations: Annotation[];
  onSelect: (annotation: Annotation) => void;
  /** A bookmark, or a passage's highlights. */
  onDelete: (group: Annotation[]) => void;
  onExport: (how: 'markdown' | 'json' | 'copy') => void;
  onClose: () => void;
}) {
  const panel = usePanel<HTMLElement>(onClose);
  const titleId = useId();
  return (
    <div className="absolute inset-0 z-10 flex">
      <button
        type="button"
        aria-label="Close notes and highlights"
        className="flex-1 bg-black/20"
        onClick={onClose}
      />
      <section
        ref={panel}
        tabIndex={-1}
        aria-labelledby={titleId}
        className="h-full w-96 max-w-[90%] overflow-y-auto border-l border-current/15 bg-(--reader-bg) p-3 shadow-lg"
      >
        <div className="flex items-center justify-between gap-2 pb-2">
          <h2 id={titleId} className="px-2 font-semibold">
            Notes and highlights
          </h2>
          {annotations.length > 0 && (
            <Menu
              label="Export"
              buttonClassName="rounded-md px-2.5 py-1.5 text-sm font-medium hover:bg-current/10 aria-expanded:bg-current/10"
              items={[
                { label: 'Export as Markdown…', onSelect: () => onExport('markdown') },
                { label: 'Export as JSON…', onSelect: () => onExport('json') },
                { label: 'Copy as Markdown', onSelect: () => onExport('copy') },
              ]}
            />
          )}
        </div>
        {annotations.length === 0 ? (
          <p className="px-2 text-sm opacity-70">
            Nothing yet. Select text to highlight it, or bookmark a page with the bookmark button.
          </p>
        ) : (
          <ol className="flex flex-col gap-1">
            {byPassage(annotations).map((group) => {
              const a = group[0]!;
              const what = a.kind === 'bookmark' ? 'bookmark' : 'highlight';
              const label = a.text || 'Bookmarked page';
              const notes = group.flatMap((g) => (g.note ? [g.note] : [])).join('\n\n');
              return (
                <li
                  key={a.id}
                  className="group flex items-start gap-1 rounded-md hover:bg-current/5"
                >
                  <button
                    type="button"
                    className="flex min-w-0 flex-1 items-start gap-2 px-2 py-2 text-left text-sm"
                    onClick={() => onSelect(a)}
                  >
                    <span className="mt-0.5 flex shrink-0 gap-0.5">
                      {a.kind === 'bookmark' ? (
                        <BookmarkIcon filled className="h-4 w-4" />
                      ) : (
                        group.map((g) => g.style && <StyleSwatch key={g.id} style={g.style} />)
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="sr-only">{a.kind === 'bookmark' ? 'Bookmark: ' : ''}</span>
                      <span className="line-clamp-3">{label}</span>
                      {notes && (
                        <span className="mt-1 line-clamp-3 block text-xs whitespace-pre-line opacity-75">
                          {notes}
                        </span>
                      )}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete ${what}: ${label.slice(0, 40)}`}
                    className="shrink-0 rounded px-2 py-2 text-xs opacity-60 hover:bg-current/10 hover:opacity-100"
                    onClick={() => onDelete(group)}
                  >
                    ✕
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </section>
    </div>
  );
}
