import { useCallback, useState } from 'react';
import { LibraryScreen } from './features/library/LibraryScreen.tsx';
import { ReaderScreen } from './features/reader/ReaderScreen.tsx';
import { useInboxArrivals } from './library/useInbox.ts';

export function App() {
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  // A book shared to the app while reading: show it arriving in the library.
  // The reader saves its position as it closes.
  useInboxArrivals(
    useCallback(() => setOpenBookId(null), []),
    openBookId !== null,
  );
  return openBookId ? (
    <ReaderScreen bookId={openBookId} onClose={() => setOpenBookId(null)} />
  ) : (
    <LibraryScreen onOpenBook={setOpenBookId} />
  );
}
