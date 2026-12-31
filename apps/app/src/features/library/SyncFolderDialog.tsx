import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import {
  deviceLabel,
  forgetDevice,
  listSyncDevices,
  tidyThisDevice,
  type SyncDevice,
} from '../../library/cleanup.ts';
import { useLibrary } from '../../library/useLibrary.ts';
import { usePlatform } from '../../platform/PlatformContext.tsx';
import { Dialog } from './Selection.tsx';

const buttonClass =
  'rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-600';
const dangerButtonClass =
  'rounded-md bg-red-700 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50';

const plural = (n: number, noun: string) => `${n.toLocaleString()} ${n === 1 ? noun : `${noun}s`}`;
const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024)).toLocaleString()} KB`;
const when = (iso: string | null) =>
  iso ? `last saved ${new Date(iso).toLocaleString()}` : 'never saved its library here';

/**
 * The library folder's `.yuga-sync`, device by device (ADR-0013): tidies this
 * device's folder, and forgets devices no longer used.
 */
export function SyncFolderDialog({ onClose }: { onClose: () => void }) {
  const platform = usePlatform();
  const library = useLibrary();
  const queryClient = useQueryClient();
  const devices = useQuery({
    queryKey: ['sync-devices'],
    queryFn: () => listSyncDevices(platform, library),
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; problem?: true } | null>(null);
  const [forgetting, setForgetting] = useState<SyncDevice | null>(null);

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setMessage(null);
    try {
      setMessage({ text: await work() });
    } catch (e) {
      setMessage({ text: e instanceof Error ? e.message : String(e), problem: true });
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries({ queryKey: ['sync-devices'] });
    }
  };

  const tidy = () =>
    run(async () => {
      const { booksForgotten, changeFiles, coversRemoved } = await tidyThisDevice(
        platform,
        library,
      );
      // The library itself changed if books went.
      if (booksForgotten) void queryClient.invalidateQueries();
      return `Tidied: ${plural(booksForgotten, 'book')} no longer in the folder dropped, ${plural(changeFiles.before, 'change file')} now ${changeFiles.after}, ${plural(coversRemoved, 'unused cover')} removed.`;
    });

  const forget = (device: SyncDevice) =>
    run(async () => {
      setForgetting(null);
      const { carried } = await forgetDevice(platform, library, device.id);
      return `Forgot the ${deviceLabel(device)}. ${plural(carried, 'change')} of its carried on by this device.`;
    });

  return (
    <Dialog
      title="Sync folder"
      onClose={() => !busy && onClose()}
      onSubmit={(e) => e.preventDefault()}
    >
      <p className="text-sm text-stone-600 dark:text-stone-300">
        Each device keeps its library and its changes in its own folder in “.yuga-sync”, in the
        library folder.
      </p>
      {devices.isPending ? (
        <p className="text-sm">Looking at the sync folder…</p>
      ) : devices.isError ? (
        <p role="alert" className="text-sm text-red-700 dark:text-red-400">
          {devices.error.message}
        </p>
      ) : !devices.data.length ? (
        <p className="text-sm">Nothing is in the sync folder yet.</p>
      ) : (
        <ul aria-label="Devices" className="flex flex-col gap-3">
          {devices.data.map((device) => (
            <li
              key={device.id}
              className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-700"
            >
              <div>
                <p className="text-sm font-medium">{deviceLabel(device)}</p>
                <p className="text-xs text-stone-500 dark:text-stone-400">
                  {when(device.savedAt)} · {plural(device.changeFiles, 'change file')} ·{' '}
                  {size(device.bytes)}
                </p>
              </div>
              {device.self ? (
                <div className="flex flex-col gap-2">
                  <p className="text-xs text-stone-500 dark:text-stone-400">
                    Tidying drops books no longer in the library folder, with their reading places,
                    notes and covers. They come back as they were if a scan finds them again.
                  </p>
                  <button
                    type="button"
                    className={`${buttonClass} self-start`}
                    disabled={busy}
                    onClick={() => void tidy()}
                  >
                    Tidy up
                  </button>
                </div>
              ) : forgetting?.id === device.id ? (
                <div className="flex flex-col gap-2">
                  <p className="text-sm">
                    Forget this device? Its folder goes, covers and all. Its changes stay: this
                    device carries them on. If it’s still in use, it will need to scan again.
                  </p>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className={dangerButtonClass}
                      disabled={busy}
                      onClick={() => void forget(device)}
                    >
                      Forget it
                    </button>
                    <button
                      type="button"
                      className={buttonClass}
                      disabled={busy}
                      onClick={() => setForgetting(null)}
                    >
                      Keep it
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  className={`${buttonClass} self-start`}
                  disabled={busy}
                  onClick={() => setForgetting(device)}
                >
                  Forget…
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p
        role="status"
        aria-live="polite"
        className={`text-sm empty:hidden ${message?.problem ? 'text-red-700 dark:text-red-400' : ''}`}
      >
        {busy ? 'Working…' : message?.text}
      </p>
      <div className="flex justify-end">
        <button type="button" className={buttonClass} disabled={busy} onClick={onClose}>
          Done
        </button>
      </div>
    </Dialog>
  );
}
