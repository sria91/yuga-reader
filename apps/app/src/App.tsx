import { useState } from 'react';
import { LibraryScreen } from './features/library/LibraryScreen.tsx';
import { ReaderScreen } from './features/reader/ReaderScreen.tsx';
import { StatsScreen } from './features/stats/StatsScreen.tsx';

type Screen = { kind: 'library' } | { kind: 'reader'; bookId: string } | { kind: 'stats' };

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'library' });
  const toLibrary = () => setScreen({ kind: 'library' });
  switch (screen.kind) {
    case 'reader':
      return <ReaderScreen bookId={screen.bookId} onClose={toLibrary} />;
    case 'stats':
      return <StatsScreen onClose={toLibrary} />;
    default:
      return (
        <LibraryScreen
          onOpenBook={(bookId) => setScreen({ kind: 'reader', bookId })}
          onShowStats={() => setScreen({ kind: 'stats' })}
        />
      );
  }
}
