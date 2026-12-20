import { useQuery } from '@tanstack/react-query';
import { usePlatform } from '../../platform/PlatformContext.tsx';

export function LibraryScreen() {
  const platform = usePlatform();
  const { data: info } = useQuery({ queryKey: ['platform-info'], queryFn: () => platform.info() });

  return (
    <div className="flex min-h-dvh flex-col bg-stone-50 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-stone-900 dark:bg-stone-900 dark:text-stone-100">
      <header className="flex items-center justify-between border-b border-stone-200 px-6 py-4 dark:border-stone-700">
        <h1 className="text-xl font-semibold">Library</h1>
        <button
          type="button"
          disabled
          title="Import arrives in Phase 1"
          className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-stone-50 disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900"
        >
          Import books
        </button>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <p className="text-lg font-medium">Your library is empty</p>
        <p className="text-sm text-stone-500 dark:text-stone-400">
          Books you import will appear here.
        </p>
      </main>

      <footer className="px-6 py-3 text-xs text-stone-500 dark:text-stone-400" aria-live="polite">
        {info ? `${info.kind} · ${info.os} · core ${info.coreVersion}` : 'Loading…'}
      </footer>
    </div>
  );
}
