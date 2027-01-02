import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { Collection, RuleCondition, SmartRule } from '../../library/collections.ts';
import { useCollections } from '../../library/useCollections.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePanel } from '../reader/usePanel.ts';
import {
  BooksIcon,
  CollectionIcon,
  PencilIcon,
  PlusIcon,
  SmartCollectionIcon,
} from './LibraryIcons.tsx';
import { useBack } from '../../components/useBack.ts';

const fieldClass =
  'rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800';
const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

/**
 * The collections, as side navigation: "All books", each collection with a
 * way to edit it, and a way to make a new one. Beside the books on wide
 * screens; on narrower ones a drawer that slides in while `open`, and closes
 * on a choice, Escape or a tap beside it.
 */
export function CollectionDrawer({
  id,
  open,
  active,
  onSelect,
  onEdit,
  onCreate,
  onClose,
}: {
  id: string;
  open: boolean;
  active: string | null;
  onSelect: (collectionId: string | null) => void;
  onEdit: (collection: Collection) => void;
  onCreate: () => void;
  onClose: () => void;
}) {
  const { data: collections = [] } = useCollections();
  const nav = useRef<HTMLElement>(null);
  const current = collections.find((c) => c.id === active);
  useBack(open ? onClose : null);

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  // Opened as a drawer: focus goes into it and stays there, Escape closes it,
  // and on closing focus goes back to where it was (the button that opened it).
  useEffect(() => {
    if (!open) return;
    const el = nav.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    el.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        close.current();
      } else if (e.key === 'Tab') {
        const all = Array.from(el.querySelectorAll<HTMLElement>('button'));
        const first = all[0];
        const last = all.at(-1);
        const inside = el.contains(document.activeElement);
        if (e.shiftKey && (!inside || document.activeElement === first)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && (!inside || document.activeElement === last)) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Not if something else took focus since, like a dialog it opened.
      if (
        !document.activeElement ||
        document.activeElement === document.body ||
        el.contains(document.activeElement)
      ) {
        opener?.focus();
      }
    };
  }, [open]);

  const choose = (collectionId: string | null) => {
    onSelect(collectionId);
    onClose();
  };
  const item = (selected: boolean) =>
    `flex min-w-0 items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm ${
      selected
        ? 'bg-stone-900 font-medium text-stone-50 dark:bg-stone-100 dark:text-stone-900'
        : 'hover:bg-stone-100 dark:hover:bg-stone-800'
    }`;

  return (
    <>
      {open && (
        <div
          data-testid="drawer-backdrop"
          className="fixed inset-0 z-30 bg-black/30 lg:hidden"
          onClick={onClose}
        />
      )}
      {/* Beside the books (wide screens), it stays below the library's header as they scroll,
          scrolling itself if long (--library-header: LibraryScreen). Narrower, it slides over them. */}
      <nav
        ref={nav}
        id={id}
        aria-label="Collections"
        className={`flex w-64 shrink-0 flex-col gap-1 overflow-y-auto border-r border-stone-200 p-3 lg:sticky lg:top-(--library-header) lg:h-[calc(100dvh-var(--library-header))] lg:self-start dark:border-stone-700 max-lg:fixed max-lg:inset-y-0 max-lg:left-0 max-lg:z-40 max-lg:w-72 max-lg:max-w-[85%] max-lg:bg-stone-50 max-lg:pt-[calc(env(safe-area-inset-top)+0.75rem)] max-lg:pb-[calc(env(safe-area-inset-bottom)+0.75rem)] max-lg:pl-[calc(env(safe-area-inset-left)+0.75rem)] max-lg:shadow-xl max-lg:transition-[translate,visibility] dark:max-lg:bg-stone-900 ${
          open ? '' : 'max-lg:invisible max-lg:-translate-x-full'
        }`}
      >
        <h2 className="px-3 pt-1 pb-2 text-xs font-semibold tracking-wide text-stone-500 uppercase dark:text-stone-400">
          Collections
        </h2>
        <button
          type="button"
          aria-pressed={!current}
          onClick={() => choose(null)}
          className={item(!current)}
        >
          <BooksIcon />
          All books
        </button>
        {collections.map((c) => (
          <div key={c.id} className="group flex items-center gap-1">
            <button
              type="button"
              aria-pressed={c.id === active}
              onClick={() => choose(c.id)}
              className={`${item(c.id === active)} flex-1`}
            >
              {c.rule ? <SmartCollectionIcon /> : <CollectionIcon />}
              <span className="truncate">{c.name}</span>
              {/* The space outside the span: a leading space inside it is dropped from the name. */}
              {c.rule && ' '}
              {c.rule && <span className="sr-only">(smart)</span>}
            </button>
            <button
              type="button"
              aria-label={`Edit “${c.name}”`}
              onClick={() => {
                onClose();
                onEdit(c);
              }}
              className="shrink-0 rounded-md p-2 text-stone-500 hover:bg-stone-100 hover:text-stone-900 dark:text-stone-400 dark:hover:bg-stone-800 dark:hover:text-stone-100"
            >
              <PencilIcon />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() => {
            onClose();
            onCreate();
          }}
          className={`${item(false)} mt-1 text-stone-600 dark:text-stone-300`}
        >
          <PlusIcon />
          New collection
        </button>
      </nav>
    </>
  );
}

const FIELD_LABELS: Record<RuleCondition['field'], string> = {
  status: 'Status is',
  tag: 'Tag is',
  author: 'Author contains',
  series: 'Series contains',
  title: 'Title contains',
};

const blank = (field: RuleCondition['field']): RuleCondition =>
  field === 'status'
    ? { field, is: 'unread' }
    : field === 'tag'
      ? { field, is: '' }
      : { field, contains: '' };

/**
 * Creates a collection (`collection` undefined) or edits one. Resolves
 * `onClose` with the collection to show, if it should change.
 */
export function CollectionDialog({
  collection,
  onClose,
}: {
  collection?: Collection;
  onClose: (show?: string | null) => void;
}) {
  const library = useLibrary();
  const queryClient = useQueryClient();
  const panel = usePanel<HTMLDivElement>(() => onClose());
  const ids = { title: useId(), name: useId(), match: useId(), tags: useId() };
  const { data: tags = [] } = useQuery({
    queryKey: ['tags'],
    queryFn: () => library.listTags(),
  });
  const [name, setName] = useState(collection?.name ?? '');
  const [smart, setSmart] = useState(collection ? !!collection.rule : false);
  const [rule, setRule] = useState<SmartRule>(
    collection?.rule?.conditions.length
      ? collection.rule
      : { match: 'all', conditions: [blank('status')] },
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const setCondition = (i: number, c: RuleCondition) =>
    setRule((r) => ({ ...r, conditions: r.conditions.map((old, j) => (j === i ? c : old)) }));

  async function run(action: () => Promise<string | null>) {
    setSaving(true);
    setError(null);
    try {
      const show = await action();
      // Not ['library-view']: `onClose` says what to show, and a refetch of the
      // stored view could land after that and undo it.
      for (const queryKey of [['collections'], ['books']])
        void queryClient.invalidateQueries({ queryKey });
      onClose(show);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }

  const save = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = smart ? rule : null;
      const saved = collection
        ? await library.collections.update(collection.id, name, r)
        : await library.collections.create(name, r);
      return saved.id;
    });
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        className="absolute inset-0 bg-black/30"
        onClick={() => onClose()}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.title}
        tabIndex={-1}
        className="relative flex max-h-full w-[34rem] max-w-full flex-col overflow-y-auto rounded-lg bg-stone-50 p-5 text-stone-900 shadow-xl dark:bg-stone-900 dark:text-stone-100"
      >
        <form onSubmit={save} className="flex flex-col gap-4">
          <h2 id={ids.title} className="text-lg font-semibold">
            {collection ? 'Edit collection' : 'New collection'}
          </h2>

          <div className="flex flex-col gap-1">
            <label htmlFor={ids.name} className="text-sm font-medium">
              Name
            </label>
            <input
              id={ids.name}
              value={name}
              required
              onChange={(e) => setName(e.target.value)}
              className={fieldClass}
            />
          </div>

          {!collection && (
            <fieldset className="flex flex-col gap-1.5 text-sm">
              <legend className="font-medium">Books in it</legend>
              <label className="flex gap-2">
                <input type="radio" checked={!smart} onChange={() => setSmart(false)} />
                Ones I add (use Edit on a book)
              </label>
              <label className="flex gap-2">
                <input type="radio" checked={smart} onChange={() => setSmart(true)} />
                Ones that match rules, kept up to date
              </label>
            </fieldset>
          )}

          {smart && (
            <fieldset className="flex flex-col gap-2 text-sm">
              <legend className="font-medium">Rules</legend>
              <div className="flex items-center gap-2">
                <label htmlFor={ids.match}>Books that match</label>
                <select
                  id={ids.match}
                  value={rule.match}
                  onChange={(e) => setRule((r) => ({ ...r, match: e.target.value as 'all' }))}
                  className={fieldClass}
                >
                  <option value="all">all of these</option>
                  <option value="any">any of these</option>
                </select>
              </div>
              {rule.conditions.map((c, i) => (
                <div key={i} className="flex gap-1.5">
                  <select
                    aria-label={`Rule ${i + 1}`}
                    value={c.field}
                    onChange={(e) =>
                      setCondition(i, blank(e.target.value as RuleCondition['field']))
                    }
                    className={fieldClass}
                  >
                    {Object.entries(FIELD_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {c.field === 'status' ? (
                    <select
                      aria-label={`Rule ${i + 1} value`}
                      value={c.is}
                      onChange={(e) =>
                        setCondition(i, { field: 'status', is: e.target.value as 'unread' })
                      }
                      className={`${fieldClass} flex-1`}
                    >
                      <option value="unread">Unread</option>
                      <option value="reading">Reading</option>
                      <option value="finished">Finished</option>
                    </select>
                  ) : (
                    <input
                      aria-label={`Rule ${i + 1} value`}
                      list={c.field === 'tag' ? ids.tags : undefined}
                      value={c.field === 'tag' ? c.is : c.contains}
                      onChange={(e) =>
                        setCondition(
                          i,
                          c.field === 'tag'
                            ? { field: 'tag', is: e.target.value }
                            : { field: c.field, contains: e.target.value },
                        )
                      }
                      className={`${fieldClass} min-w-0 flex-1`}
                    />
                  )}
                  {rule.conditions.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Remove rule ${i + 1}`}
                      onClick={() =>
                        setRule((r) => ({
                          ...r,
                          conditions: r.conditions.filter((_, j) => j !== i),
                        }))
                      }
                      className={buttonClass}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
              <datalist id={ids.tags}>
                {tags.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              <button
                type="button"
                onClick={() =>
                  setRule((r) => ({ ...r, conditions: [...r.conditions, blank('tag')] }))
                }
                className="self-start underline underline-offset-2"
              >
                Add rule
              </button>
            </fieldset>
          )}

          {error && (
            <p role="alert" className="text-sm text-red-700 dark:text-red-400">
              {error}
            </p>
          )}

          {confirmDelete && collection ? (
            <div className="flex flex-wrap items-center justify-end gap-2 text-sm">
              <p className="flex-1">Delete “{collection.name}”? Its books stay in your library.</p>
              <button type="button" onClick={() => setConfirmDelete(false)} className={buttonClass}>
                Keep it
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() =>
                  void run(async () => {
                    await library.collections.remove(collection.id);
                    return null;
                  })
                }
                className="rounded-md bg-red-700 px-4 py-2 text-sm font-medium text-white disabled:opacity-50"
              >
                Delete collection
              </button>
            </div>
          ) : (
            <div className="flex justify-end gap-2">
              {collection && (
                <button
                  type="button"
                  onClick={() => setConfirmDelete(true)}
                  className={`${buttonClass} mr-auto text-red-700 dark:text-red-400`}
                >
                  Delete…
                </button>
              )}
              <button type="button" onClick={() => onClose()} className={buttonClass}>
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || !name.trim()}
                className={primaryButtonClass}
              >
                {saving ? 'Saving…' : collection ? 'Save' : 'Create'}
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
