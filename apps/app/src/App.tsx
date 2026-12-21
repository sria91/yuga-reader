import { useState } from 'react';
import { LibraryScreen } from './features/library/LibraryScreen.tsx';
import { ReaderScreen } from './features/reader/ReaderScreen.tsx';

export function App() {
  const [openBookId, setOpenBookId] = useState<string | null>(null);
  return openBookId ? (
    <ReaderScreen bookId={openBookId} onClose={() => setOpenBookId(null)} />
  ) : (
    <LibraryScreen onOpenBook={setOpenBookId} />
  );
}
