import { useEffect, useRef, useState } from 'react';
import { usePlatform } from '../platform/PlatformContext.tsx';
import type { Inbox } from '../platform/types.ts';
import type { ImportFile } from './library.ts';

/** `1734771234567-0-Pride_and_Prejudice.epub` → `Pride_and_Prejudice.epub` (see src-tauri/src/inbox.rs). */
export function inboxDisplayName(name: string): string {
  return name.replace(/^\d+-\d+-/, '');
}

function inboxFile(inbox: Inbox, name: string): ImportFile {
  return {
    name: inboxDisplayName(name),
    // Read on demand: imports run one book at a time, bounding memory use.
    async arrayBuffer() {
      const bytes = await inbox.read(name);
      return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
        ? (bytes.buffer as ArrayBuffer)
        : (bytes.slice().buffer as ArrayBuffer);
    },
  };
}

/** Calls `onRequest` when books may have arrived: the OS says so, or the app comes back to the front. */
function useArrivals(inbox: Inbox, onRequest: () => void) {
  const handler = useRef(onRequest);
  useEffect(() => {
    handler.current = onRequest;
  }, [onRequest]);
  useEffect(() => {
    const request = () => handler.current();
    const onVisible = () => document.visibilityState === 'visible' && request();
    const unsubscribe = inbox.subscribe(request);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [inbox]);
}

/**
 * Imports whatever is waiting in the inbox: on mount (a cold start from a
 * share), on arrival, and on returning to the app. Waits while `busy` (another
 * import is running). Entries are removed once imported, whatever the result:
 * failures are reported by `importFiles`, and retrying them would loop.
 */
export function useInboxImport(
  importFiles: (files: ImportFile[]) => Promise<unknown>,
  busy: boolean,
) {
  const { inbox } = usePlatform();
  const [requested, setRequested] = useState(1);
  const [finished, setFinished] = useState(0);
  const handled = useRef(0);
  const running = useRef(false);
  const run = useRef(importFiles);
  useEffect(() => {
    run.current = importFiles;
  }, [importFiles]);

  useArrivals(inbox, () => setRequested((n) => n + 1));

  useEffect(() => {
    if (busy || running.current || handled.current === requested) return;
    handled.current = requested;
    running.current = true;
    void (async () => {
      const names = await inbox.list();
      if (names.length === 0) return;
      await run.current(names.map((name) => inboxFile(inbox, name)));
      await Promise.all(names.map((name) => inbox.remove(name)));
    })()
      .catch((e: unknown) => console.error('Inbox import failed:', e))
      .finally(() => {
        running.current = false;
        // Requests that came in meanwhile run now.
        setFinished((n) => n + 1);
      });
  }, [inbox, busy, requested, finished]);
}

/** Calls `onArrival` when books are waiting in the inbox, e.g. to leave the reader for the library. */
export function useInboxArrivals(onArrival: () => void, enabled: boolean) {
  const { inbox } = usePlatform();
  const latest = useRef({ onArrival, enabled });
  useEffect(() => {
    latest.current = { onArrival, enabled };
  }, [onArrival, enabled]);
  useArrivals(inbox, () => {
    if (!latest.current.enabled) return;
    void inbox.list().then(
      (names) => names.length > 0 && latest.current.onArrival(),
      () => undefined,
    );
  });
}
