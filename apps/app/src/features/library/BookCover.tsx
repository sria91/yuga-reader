import { useEffect, useState } from 'react';
import { useLibrary } from '../../library/useLibrary.ts';

/** The stored cover, or a placeholder with the title. */
export function BookCover({ coverPath, title }: { coverPath: string | null; title: string }) {
  const library = useLibrary();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!coverPath) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void library.readCover(coverPath).then((blob) => {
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
        <img src={url} alt="" className="h-full w-full object-cover" />
      ) : (
        <div className="flex h-full items-center justify-center p-3 text-center text-sm text-stone-500 dark:text-stone-400">
          {title}
        </div>
      )}
    </div>
  );
}
