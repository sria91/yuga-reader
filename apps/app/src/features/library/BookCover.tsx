import { useEffect, useState } from 'react';
import type { Library } from '../../library/library.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import type { PlatformAdapter } from '../../platform/types.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';

/**
 * Recently shown covers, per platform: not per `Library`, as each component
 * has its own (`useLibrary`). The grid mounts only the cards in view, so
 * scrolling back up would otherwise read every cover from storage again, and
 * on Android from a cloud drive that is a download each. Cover paths carry
 * the book's id, so another folder's library never shows one of these.
 * Thumbnails are a few tens of kilobytes; 400 of them is a few screens' worth.
 */
const CACHE_SIZE = 400;
const caches = new WeakMap<PlatformAdapter, Map<string, Promise<Blob | null>>>();

function cachedCover(
  platform: PlatformAdapter,
  library: Library,
  coverPath: string,
): Promise<Blob | null> {
  let cache = caches.get(platform);
  if (!cache) caches.set(platform, (cache = new Map()));
  let blob = cache.get(coverPath);
  if (blob) cache.delete(coverPath);
  else {
    const read = library.readCover(coverPath).catch(() => null);
    // One that couldn't be read (the folder busy, or still downloading) is tried again next time.
    void read.then((b) => {
      if (!b && cache.get(coverPath) === read) cache.delete(coverPath);
    });
    blob = read;
  }
  // Re-inserted: a Map iterates oldest first, so the first key is the least recently used.
  cache.set(coverPath, blob);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return blob;
}

/** The stored cover, or a placeholder with the title (left out when `compact`). */
export function BookCover({
  coverPath,
  title,
  compact = false,
}: {
  coverPath: string | null;
  title: string;
  /** Too small to show the title: a plain placeholder instead. */
  compact?: boolean;
}) {
  const platform = usePlatform();
  const library = useLibrary();
  const [url, setUrl] = useState<string | null>(null);
  /** Wider than the 2:3 slot: it fills the width; otherwise the height. */
  const [wide, setWide] = useState(false);

  useEffect(() => {
    if (!coverPath) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void cachedCover(platform, library, coverPath).then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [platform, library, coverPath]);

  // The whole cover, fitted into the slot, never cropped: a wide or short one
  // sits at the bottom (in the list, the middle), like a book on a shelf. It
  // fills the slot's width or its height, by its own shape, scaled up or down;
  // positioned absolutely, as WebKit sizes it reliably only that way.
  return url ? (
    <div className="relative aspect-[2/3] w-full">
      <img
        src={url}
        alt=""
        decoding="async"
        onLoad={(e) => {
          const img = e.currentTarget;
          if (img.naturalHeight) setWide(img.naturalWidth / img.naturalHeight > 2 / 3);
        }}
        className={`absolute left-1/2 -translate-x-1/2 rounded shadow-sm ${
          wide ? 'h-auto w-full' : 'h-full w-auto max-w-none'
        } ${compact ? 'top-1/2 -translate-y-1/2' : 'bottom-0'}`}
      />
    </div>
  ) : (
    <div className="aspect-[2/3] w-full overflow-hidden rounded bg-stone-200 shadow-sm dark:bg-stone-700">
      {!compact && (
        <div className="flex h-full items-center justify-center p-3 text-center text-sm text-stone-500 dark:text-stone-400">
          {title}
        </div>
      )}
    </div>
  );
}

/** Marks a PDF book, which an EPUB of the same work may sit beside. */
export function FormatMark({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-block rounded bg-stone-900/85 px-1.5 py-px text-[10px] leading-4 font-bold tracking-wide text-white shadow-sm ${className}`}
    >
      PDF
    </span>
  );
}
