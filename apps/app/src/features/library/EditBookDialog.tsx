import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type FormEvent } from 'react';
import type { BookDetails } from '../../library/library.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePanel } from '../reader/usePanel.ts';
import { BookCover } from './BookCover.tsx';
import { useCollections } from '../../library/useCollections.ts';

const fieldClass =
  'w-full rounded-md border border-stone-300 bg-white px-2 py-1.5 text-sm dark:border-stone-600 dark:bg-stone-800';
const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const primaryButtonClass =
  'rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900';

/**
 * Edits a book's title, authors, series, tags and cover. Edits are kept by
 * Yuga; the EPUB file is never changed (ADR-0004).
 */
export function EditBookDialog({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const library = useLibrary();
  const { data: details } = useQuery({
    queryKey: ['book-details', bookId],
    queryFn: () => library.getBookDetails(bookId),
  });
  const { data: tags } = useQuery({ queryKey: ['tags'], queryFn: () => library.listTags() });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Cancel"
        tabIndex={-1}
        className="absolute inset-0 bg-black/30"
        onClick={onClose}
      />
      {details === undefined ? null : details === null ? (
        <Panel title="Book not found" onClose={onClose}>
          <p className="text-sm">This book is no longer in your library.</p>
          <div className="flex justify-end">
            <button type="button" className={buttonClass} onClick={onClose}>
              Close
            </button>
          </div>
        </Panel>
      ) : (
        <EditForm details={details} knownTags={tags ?? []} onClose={onClose} />
      )}
    </div>
  );
}

function Panel({
  title,
  onClose,
  onSubmit,
  children,
}: {
  title: string;
  onClose: () => void;
  onSubmit?: (e: FormEvent<HTMLFormElement>) => void;
  children: React.ReactNode;
}) {
  const panel = usePanel<HTMLDivElement>(onClose);
  const titleId = useId();
  return (
    <div
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      tabIndex={-1}
      className="relative flex max-h-full w-[32rem] max-w-full flex-col overflow-y-auto rounded-lg bg-stone-50 p-5 text-stone-900 shadow-xl dark:bg-stone-900 dark:text-stone-100"
    >
      <form onSubmit={onSubmit} className="flex flex-col gap-4">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        {children}
      </form>
    </div>
  );
}

function EditForm({
  details,
  knownTags,
  onClose,
}: {
  details: BookDetails;
  knownTags: string[];
  onClose: () => void;
}) {
  const library = useLibrary();
  const queryClient = useQueryClient();
  const ids = { title: useId(), series: useId(), index: useId(), tags: useId(), list: useId() };
  const [title, setTitle] = useState(details.title);
  const [authors, setAuthors] = useState(details.authors.length ? details.authors : ['']);
  const [seriesName, setSeriesName] = useState(details.series?.name ?? '');
  const [seriesIndex, setSeriesIndex] = useState(details.series?.index?.toString() ?? '');
  const [tags, setTags] = useState(details.tags.join(', '));
  /** A chosen replacement cover, and a URL to preview it. */
  const [cover, setCover] = useState<{ file: File; url: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const manual = (useCollections().data ?? []).filter((c) => !c.rule);
  const { data: inCollections } = useQuery({
    queryKey: ['book-collections', details.id],
    queryFn: () => library.collections.ofBook(details.id),
  });
  /** Collections ticked or unticked in this dialog, by id. */
  const [membership, setMembership] = useState<Record<string, boolean>>({});
  const isMember = (id: string) => membership[id] ?? inCollections?.includes(id) ?? false;

  // Frees the previous preview when another image is chosen, and the last one on close.
  useEffect(
    () => () => {
      if (cover) URL.revokeObjectURL(cover.url);
    },
    [cover],
  );

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    let saved = false;
    try {
      await library.updateBook(details.id, {
        title,
        authors,
        series: seriesName.trim()
          ? { name: seriesName, index: seriesIndex.trim() ? Number(seriesIndex) : null }
          : null,
        tags: tags.split(','),
      });
      for (const [collectionId, member] of Object.entries(membership))
        if (member !== inCollections?.includes(collectionId))
          await library.collections.setMembership(collectionId, [details.id], member);
      saved = true;
      if (cover)
        await library.replaceCover(details.id, new Uint8Array(await cover.file.arrayBuffer()));
      onClose();
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      setError(saved ? `The details were saved, but not the cover: ${reason}` : reason);
    } finally {
      setSaving(false);
      for (const queryKey of [
        ['books'],
        ['book-details', details.id],
        ['book-collections', details.id],
        ['tags'],
      ])
        void queryClient.invalidateQueries({ queryKey });
    }
  }

  const setAuthor = (i: number, name: string) =>
    setAuthors((list) => list.map((a, j) => (j === i ? name : a)));

  return (
    <Panel title="Edit book details" onClose={onClose} onSubmit={save}>
      <div className="flex gap-4">
        <div className="flex w-28 shrink-0 flex-col gap-2">
          {cover ? (
            <div className="aspect-[2/3] w-full overflow-hidden rounded bg-stone-200 shadow-sm">
              <img src={cover.url} alt="New cover" className="h-full w-full object-cover" />
            </div>
          ) : (
            <BookCover coverPath={details.coverPath} title={details.title} />
          )}
          <label className={`${buttonClass} cursor-pointer text-center focus-within:outline-2`}>
            Change cover…
            <input
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                setCover(file ? { file, url: URL.createObjectURL(file) } : null);
              }}
            />
          </label>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div>
            <label htmlFor={ids.title} className="text-sm font-medium">
              Title
            </label>
            <input
              id={ids.title}
              value={title}
              required
              onChange={(e) => setTitle(e.target.value)}
              className={fieldClass}
            />
          </div>

          <fieldset className="flex flex-col gap-1.5">
            <legend className="text-sm font-medium">Authors</legend>
            {authors.map((name, i) => (
              <div key={i} className="flex gap-1.5">
                <input
                  aria-label={`Author ${i + 1}`}
                  value={name}
                  onChange={(e) => setAuthor(i, e.target.value)}
                  className={fieldClass}
                />
                {authors.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove author ${i + 1}`}
                    onClick={() => setAuthors((list) => list.filter((_, j) => j !== i))}
                    className={buttonClass}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
            <button
              type="button"
              onClick={() => setAuthors((list) => [...list, ''])}
              className="self-start text-sm underline underline-offset-2"
            >
              Add author
            </button>
          </fieldset>

          <div className="flex gap-2">
            <div className="flex-1">
              <label htmlFor={ids.series} className="text-sm font-medium">
                Series
              </label>
              <input
                id={ids.series}
                value={seriesName}
                onChange={(e) => setSeriesName(e.target.value)}
                className={fieldClass}
              />
            </div>
            <div className="w-20">
              <label htmlFor={ids.index} className="text-sm font-medium">
                Number
              </label>
              <input
                id={ids.index}
                type="number"
                min={0}
                step="any"
                value={seriesIndex}
                disabled={!seriesName.trim()}
                onChange={(e) => setSeriesIndex(e.target.value)}
                className={fieldClass}
              />
            </div>
          </div>

          <div>
            <label htmlFor={ids.tags} className="text-sm font-medium">
              Tags
            </label>
            <input
              id={ids.tags}
              value={tags}
              list={ids.list}
              placeholder="Separate tags with commas"
              onChange={(e) => setTags(e.target.value)}
              className={fieldClass}
            />
            <datalist id={ids.list}>
              {knownTags.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          </div>
        </div>
      </div>

      {manual.length > 0 && (
        <fieldset className="flex flex-col gap-1 text-sm">
          <legend className="font-medium">Collections</legend>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {manual.map((c) => (
              <label key={c.id} className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={isMember(c.id)}
                  disabled={!inCollections}
                  onChange={(e) => setMembership((m) => ({ ...m, [c.id]: e.target.checked }))}
                />
                {c.name}
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <p className="text-xs break-all text-stone-500 dark:text-stone-400">
        File: {details.filePath}. Changes are kept by Yuga Reader; the file isn’t changed.
      </p>

      {error && (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onClose} className={buttonClass}>
          Cancel
        </button>
        <button type="submit" disabled={saving || !title.trim()} className={primaryButtonClass}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Panel>
  );
}
