import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { Collection, RuleCondition, SmartRule } from '../../library/collections.ts';
import { useCollections } from '../../library/useCollections.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePanel } from '../reader/usePanel.ts';

const fieldClass =
  'rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800';
const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

/** "All books", one chip per collection, and a way to make a new one. */
export function CollectionBar({
  active,
  onSelect,
  onEdit,
  onCreate,
}: {
  active: string | null;
  onSelect: (collectionId: string | null) => void;
  onEdit: (collection: Collection) => void;
  onCreate: () => void;
}) {
  const { data: collections = [] } = useCollections();
  const chip = (selected: boolean) =>
    `shrink-0 rounded-full border px-3 py-1 text-sm ${
      selected
        ? 'border-stone-900 bg-stone-900 text-stone-50 dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900'
        : 'border-stone-300 dark:border-stone-600'
    }`;
  const current = collections.find((c) => c.id === active);

  return (
    <nav aria-label="Collections" className="flex items-center gap-2 overflow-x-auto px-6 pt-4">
      <button
        type="button"
        aria-pressed={!current}
        onClick={() => onSelect(null)}
        className={chip(!current)}
      >
        All books
      </button>
      {collections.map((c) => (
        <button
          key={c.id}
          type="button"
          aria-pressed={c.id === active}
          onClick={() => onSelect(c.id)}
          className={chip(c.id === active)}
        >
          {c.rule && (
            <span aria-hidden="true" className="mr-1">
              ✦
            </span>
          )}
          {c.name}
          {/* The space outside the span: a leading space inside it is dropped from the name. */}
          {c.rule && ' '}
          {c.rule && <span className="sr-only">(smart)</span>}
        </button>
      ))}
      <button type="button" onClick={onCreate} className="shrink-0 px-2 py-1 text-sm underline">
        New collection
      </button>
      {current && (
        <button
          type="button"
          onClick={() => onEdit(current)}
          className="ml-auto shrink-0 px-2 py-1 text-sm underline"
        >
          Edit “{current.name}”
        </button>
      )}
    </nav>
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
