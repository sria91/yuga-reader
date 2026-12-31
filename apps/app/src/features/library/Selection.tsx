import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { Collection } from '../../library/collections.ts';
import type { BookStatusFilter } from '../../library/library.ts';
import { useCollections } from '../../library/useCollections.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePanel } from '../reader/usePanel.ts';

const fieldClass =
  'rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800';
const barButtonClass =
  'rounded-md border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600 dark:bg-stone-800';
const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const dangerButtonClass =
  'rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

function books(n: number): string {
  return `${n.toLocaleString()} ${n === 1 ? 'book' : 'books'}`;
}

export type BulkDialog = 'collection' | 'tags' | 'delete' | null;

/**
 * What can be done to the selected books, along the bottom of the screen
 * while selecting. Actions apply to the selected books the library shows.
 */
export function SelectionBar({
  selected,
  shown,
  status,
  collection,
  dialog,
  onDialog,
  onSelectAll,
  onSelectNone,
  onDone,
  onHeight,
}: {
  selected: string[];
  shown: number;
  /** What the library shows: removed books can only be restored. */
  status: BookStatusFilter;
  /** The collection on screen, if any: its books can be taken out of it. */
  collection: Collection | undefined;
  dialog: BulkDialog;
  onDialog: (dialog: BulkDialog) => void;
  onSelectAll: () => void;
  onSelectNone: () => void;
  onDone: () => void;
  /** Told the bar's height, and again whenever it changes. */
  onHeight?: (px: number) => void;
}) {
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = bar.current;
    if (!el || !onHeight) return;
    onHeight(el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => onHeight(el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [onHeight]);
  const library = useLibrary();
  const queryClient = useQueryClient();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const none = selected.length === 0;
  const removedView = status === 'removed';

  async function run(action: () => Promise<string>) {
    setBusy(true);
    try {
      setMessage(await action());
      for (const queryKey of [['books'], ['tags'], ['book-collections']])
        void queryClient.invalidateQueries({ queryKey });
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  const action = (label: string, act: () => Promise<string>) => (
    <button
      type="button"
      disabled={none || busy}
      onClick={() => void run(act)}
      className={barButtonClass}
    >
      {label}
    </button>
  );

  return (
    <>
      <div
        ref={bar}
        role="region"
        aria-label="Selected books"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-stone-100/95 px-6 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lg backdrop-blur dark:border-stone-700 dark:bg-stone-800/95"
      >
        <div className="flex flex-wrap items-center gap-2">
          <p className="mr-2 text-sm font-medium" data-testid="selected-count">
            {selected.length ? `${books(selected.length)} selected` : 'Select books'}
          </p>
          {selected.length < shown ? (
            <button type="button" onClick={onSelectAll} className={barButtonClass}>
              Select all {shown.toLocaleString()}
            </button>
          ) : (
            <button type="button" onClick={onSelectNone} className={barButtonClass}>
              Select none
            </button>
          )}
          <span className="hidden h-6 w-px bg-stone-300 sm:block dark:bg-stone-600" />
          {removedView ? (
            <>
              {action('Restore', async () => {
                await library.removeBooks(selected, false);
                return `Restored ${books(selected.length)} to the library.`;
              })}
              {library.canDeleteBooks && (
                <button
                  type="button"
                  disabled={none || busy}
                  onClick={() => onDialog('delete')}
                  className={`${barButtonClass} text-red-700 dark:text-red-400`}
                >
                  Delete from disk…
                </button>
              )}
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={none || busy}
                onClick={() => onDialog('collection')}
                className={barButtonClass}
              >
                Add to collection…
              </button>
              {collection &&
                !collection.rule &&
                action(`Remove from “${collection.name}”`, async () => {
                  await library.collections.setMembership(collection.id, selected, false);
                  return `Took ${books(selected.length)} out of “${collection.name}”.`;
                })}
              <button
                type="button"
                disabled={none || busy}
                onClick={() => onDialog('tags')}
                className={barButtonClass}
              >
                Tags…
              </button>
              {action('Mark finished', async () => {
                await library.markBooks(selected, 'finished');
                return `Marked ${books(selected.length)} finished.`;
              })}
              {action('Mark unread', async () => {
                await library.markBooks(selected, 'unread');
                return `Marked ${books(selected.length)} unread.`;
              })}
              {status === 'archived'
                ? action('Unarchive', async () => {
                    await library.archiveBooks(selected, false);
                    return `Put ${books(selected.length)} back in the library.`;
                  })
                : action('Archive', async () => {
                    await library.archiveBooks(selected, true);
                    return `Archived ${books(selected.length)}. Find them under Show: Archived.`;
                  })}
              {action('Remove from library', async () => {
                await library.removeBooks(selected, true);
                return `Removed ${books(selected.length)} from the library; the files stay in the folder. Find them under Show: Removed.`;
              })}
            </>
          )}
          <button type="button" onClick={onDone} className={`${primaryButtonClass} ml-auto`}>
            Done
          </button>
        </div>
        <p role="status" className="text-xs text-stone-600 empty:hidden dark:text-stone-300">
          {message}
        </p>
      </div>

      {dialog === 'collection' && (
        <AddToCollectionDialog
          bookIds={selected}
          onClose={(done) => {
            onDialog(null);
            if (done) {
              setMessage(done);
              for (const queryKey of [['books'], ['collections'], ['book-collections']])
                void queryClient.invalidateQueries({ queryKey });
            }
          }}
        />
      )}
      {dialog === 'delete' && (
        <DeleteBooksDialog
          bookIds={selected}
          onClose={(done) => {
            onDialog(null);
            if (done) {
              setMessage(done);
              for (const queryKey of [['books'], ['tags'], ['collections'], ['book-collections']])
                void queryClient.invalidateQueries({ queryKey });
            }
          }}
        />
      )}
      {dialog === 'tags' && (
        <TagsDialog
          bookIds={selected}
          onClose={(done) => {
            onDialog(null);
            if (done) {
              setMessage(done);
              for (const queryKey of [['books'], ['tags'], ['collections']])
                void queryClient.invalidateQueries({ queryKey });
            }
          }}
        />
      )}
    </>
  );
}

export function Dialog({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
  children: ReactNode;
}) {
  const panel = usePanel<HTMLDivElement>(onClose);
  const titleId = useId();
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        className="absolute inset-0 bg-black/30"
        onClick={onClose}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="relative flex max-h-full w-[26rem] max-w-full flex-col overflow-y-auto rounded-lg bg-stone-50 p-5 text-stone-900 shadow-xl dark:bg-stone-900 dark:text-stone-100"
      >
        <form onSubmit={onSubmit} className="flex flex-col gap-4">
          <h2 id={titleId} className="text-lg font-semibold">
            {title}
          </h2>
          {children}
        </form>
      </div>
    </div>
  );
}

/** Asks before deleting removed books' files from the disk for good. */
function DeleteBooksDialog({
  bookIds,
  onClose,
}: {
  bookIds: string[];
  onClose: (done?: string) => void;
}) {
  const library = useLibrary();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const count = books(bookIds.length);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const { deleted, failed } = await library.deleteRemovedBooks(bookIds);
      const done = deleted ? `Deleted ${books(deleted)} from the disk.` : '';
      if (failed.length) {
        const [first] = failed;
        const more = failed.length > 1 ? ` (and ${books(failed.length - 1)} more)` : '';
        onClose(`${done} Couldn’t delete “${first!.title}”${more}: ${first!.reason}`.trim());
      } else onClose(done);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={`Delete ${count} from the disk?`}
      onClose={() => !busy && onClose()}
      onSubmit={(e) => void submit(e)}
    >
      <p className="text-sm">
        {bookIds.length === 1 ? 'The book’s file is' : 'Their files are'} deleted from the library
        folder for good, and from every device that syncs it. Their reading places, highlights and
        notes go too. This can’t be undone.
      </p>
      <p className="text-xs text-stone-500 dark:text-stone-400">
        A Calibre library keeps the book’s folder and still lists it; remove it in Calibre too.
      </p>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" className={buttonClass} disabled={busy} onClick={() => onClose()}>
          Cancel
        </button>
        <button type="submit" className={dangerButtonClass} disabled={busy}>
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </Dialog>
  );
}

const NEW = '';

/** Puts the selected books in a manual collection, or a new one. */
function AddToCollectionDialog({
  bookIds,
  onClose,
}: {
  bookIds: string[];
  onClose: (done?: string) => void;
}) {
  const library = useLibrary();
  const { data: collections = [] } = useCollections();
  const manual = collections.filter((c) => !c.rule);
  const ids = { collection: useId(), name: useId() };
  const [choice, setChoice] = useState<string | null>(null);
  const target = choice ?? manual[0]?.id ?? NEW;
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        const collection =
          target === NEW
            ? await library.collections.create(name, null)
            : manual.find((c) => c.id === target)!;
        await library.collections.setMembership(collection.id, bookIds, true);
        onClose(`Added ${books(bookIds.length)} to “${collection.name}”.`);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setSaving(false);
      }
    })();
  };

  return (
    <Dialog
      title={`Add ${books(bookIds.length)} to a collection`}
      onClose={onClose}
      onSubmit={submit}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.collection} className="text-sm font-medium">
          Collection
        </label>
        <select
          id={ids.collection}
          value={target}
          onChange={(e) => setChoice(e.target.value)}
          className={fieldClass}
        >
          {manual.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
          <option value={NEW}>New collection…</option>
        </select>
        {collections.length > manual.length && (
          <p className="text-xs text-stone-500 dark:text-stone-400">
            Smart collections aren’t listed: books join them by matching their rules.
          </p>
        )}
      </div>
      {target === NEW && (
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.name} className="text-sm font-medium">
            Name of the new collection
          </label>
          <input
            id={ids.name}
            value={name}
            required
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={() => onClose()} className={buttonClass}>
          Cancel
        </button>
        <button type="submit" disabled={saving} className={primaryButtonClass}>
          Add
        </button>
      </div>
    </Dialog>
  );
}

/** Adds a tag to the selected books, or takes it off them. */
function TagsDialog({ bookIds, onClose }: { bookIds: string[]; onClose: (done?: string) => void }) {
  const library = useLibrary();
  const { data: tags = [] } = useQuery({ queryKey: ['tags'], queryFn: () => library.listTags() });
  const ids = { tag: useId(), list: useId() };
  const [tag, setTag] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const apply = (add: boolean) => {
    setSaving(true);
    setError(null);
    void (async () => {
      try {
        const name = tag.trim();
        const changed = await library.tagBooks(bookIds, name, add);
        onClose(
          add
            ? `Tagged ${books(changed)} “${name}”.`
            : `Took the tag “${name}” off ${books(changed)}.`,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        setSaving(false);
      }
    })();
  };

  return (
    <Dialog
      title={`Tags for ${books(bookIds.length)}`}
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        apply(true);
      }}
    >
      <div className="flex flex-col gap-1">
        <label htmlFor={ids.tag} className="text-sm font-medium">
          Tag
        </label>
        <input
          id={ids.tag}
          value={tag}
          list={ids.list}
          required
          onChange={(e) => setTag(e.target.value)}
          className={fieldClass}
        />
        <datalist id={ids.list}>
          {tags.map((t) => (
            <option key={t} value={t} />
          ))}
        </datalist>
      </div>
      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={() => onClose()} className={buttonClass}>
          Cancel
        </button>
        <button
          type="button"
          disabled={saving || !tag.trim()}
          onClick={() => apply(false)}
          className={buttonClass}
        >
          Remove tag
        </button>
        <button type="submit" disabled={saving} className={primaryButtonClass}>
          Add tag
        </button>
      </div>
    </Dialog>
  );
}
