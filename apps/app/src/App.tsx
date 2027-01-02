import { useEffect, useState } from 'react';
import { Toast, ToastRegion } from './components/Toast.tsx';
import { goBack } from './components/useBack.ts';
import { LibraryScreen } from './features/library/LibraryScreen.tsx';
import { ReaderScreen } from './features/reader/ReaderScreen.tsx';
import { StatsScreen } from './features/stats/StatsScreen.tsx';
import { usePlatform } from './platform/PlatformContext.tsx';

type Screen = { kind: 'library' } | { kind: 'reader'; bookId: string } | { kind: 'stats' };

/** How soon a second back gesture on the library must come to close the app. */
export const BACK_AGAIN_MS = 2000;

export function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'library' });
  const toLibrary = () => setScreen({ kind: 'library' });
  const askedToExit = useSystemBack();
  return (
    <>
      {screen.kind === 'reader' ? (
        <ReaderScreen bookId={screen.bookId} onClose={toLibrary} />
      ) : screen.kind === 'stats' ? (
        <StatsScreen onClose={toLibrary} />
      ) : (
        <LibraryScreen
          onOpenBook={(bookId) => setScreen({ kind: 'reader', bookId })}
          onShowStats={() => setScreen({ kind: 'stats' })}
        />
      )}
      {askedToExit.shown && (
        <ToastRegion>
          <Toast autoHideMs={BACK_AGAIN_MS} onClose={askedToExit.dismiss}>
            <p className="py-2 text-sm">Swipe back again to close Yuga Reader</p>
          </Toast>
        </ToastRegion>
      )}
    </>
  );
}

/**
 * The system's back gesture (Android): goes back a step in the app (see
 * useBack.ts); on the library, with nothing open, asks for it again, and a
 * second one soon after closes the app.
 */
function useSystemBack() {
  const platform = usePlatform();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const button = platform.backButton;
    if (!button) return;
    let askedAt = -Infinity;
    return button.listen(() => {
      if (goBack()) {
        askedAt = -Infinity;
        setShown(false);
      } else if (Date.now() - askedAt < BACK_AGAIN_MS) {
        void button.exit();
      } else {
        askedAt = Date.now();
        setShown(true);
      }
    });
  }, [platform]);
  return { shown, dismiss: () => setShown(false) };
}
