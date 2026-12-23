import { useEffect, useState } from 'react';
import type { Library } from '../../library/library.ts';
import { useLibrary } from '../../library/useLibrary.ts';

/**
 * Recently shown covers, per library. The grid mounts only the cards in view,
 * so scrolling back up would otherwise read every cover from storage again.
 * Thumbnails are a few tens of kilobytes; 400 of them is a few screens' worth.
 */
const CACHE_SIZE = 400;
const caches = new WeakMap<Library, Map<string, Promise<Blob | null>>>();

function cachedCover(library: Library, coverPath: string): Promise<Blob | null> {
  let cache = caches.get(library);
  if (!cache) caches.set(library, (cache = new Map()));
  let blob = cache.get(coverPath);
  if (blob) cache.delete(coverPath);
  else blob = library.readCover(coverPath).catch(() => null);
  // Re-inserted: a Map iterates oldest first, so the first key is the least recently used.
  cache.set(coverPath, blob);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return blob;
}

/** The stored cover, or a placeholder with the title. */
export function BookCover({ coverPath, title }: { coverPath: string | null; title: string }) {
  const library = useLibrary();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!coverPath) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void cachedCover(library, coverPath).then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [library, coverPath]);

  return (
    <div className="aspect-[2/3] w-full overflow-hidden rounded bg-stone-200 shadow-sm dark:bg-stone-700">
      {url ? (
        <img src={url} alt="" decoding="async" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-center justify-center p-3 text-center text-sm text-stone-500 dark:text-stone-400">
          {title}
        </div>
      )}
    </div>
  );
}
