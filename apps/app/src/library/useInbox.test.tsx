import { act, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { LibraryScreen } from '../features/library/LibraryScreen.tsx';
import { PlatformProvider } from '../platform/PlatformContext.tsx';
import { createFakePlatform } from '../test/fakePlatform.ts';
import { renderWithProviders } from '../test/render.tsx';
import { inboxDisplayName, useInboxArrivals } from './useInbox.ts';

const BOOKS = { emma: { title: 'Emma' }, pride: { title: 'Pride and Prejudice' } };

describe('inbox', () => {
  it('imports books waiting at startup, then empties the inbox', async () => {
    const platform = await createFakePlatform(BOOKS);
    platform.inbox.entries.set('100-0-emma.epub', new TextEncoder().encode('emma'));
    platform.inbox.entries.set('100-1-notes.epub', new TextEncoder().encode('garbage'));
    await renderWithProviders(<LibraryScreen />, platform);

    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Imported 1 book · 1 could not be read.');
    // The display name drops the inbox's ordering prefix.
    expect(screen.getByText('notes.epub: not a ZIP archive')).toBeInTheDocument();
    await waitFor(() => expect(platform.inbox.entries.size).toBe(0));
  });

  it('imports books that arrive while the library is open', async () => {
    const platform = await createFakePlatform(BOOKS);
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByText('Your library is empty');

    act(() => platform.inbox.deliver('200-0-pride.epub', 'pride'));
    expect(await screen.findByRole('button', { name: /^Pride and Prejudice/ })).toBeInTheDocument();
    await waitFor(() => expect(platform.inbox.entries.size).toBe(0));

    act(() => platform.inbox.deliver('300-0-pride-again.epub', 'pride'));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('1 already in your library.'),
    );
  });

  it('checks again when the app returns to the front', async () => {
    const platform = await createFakePlatform(BOOKS);
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByText('Your library is empty');
    // Android may copy a share in without the page hearing about it (e.g. while it reloads).
    platform.inbox.entries.set('400-0-emma.epub', new TextEncoder().encode('emma'));
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
  });

  it('reports arrivals only when enabled and something is waiting', async () => {
    const platform = await createFakePlatform(BOOKS);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <PlatformProvider adapter={platform}>{children}</PlatformProvider>
    );
    const onArrival = vi.fn();
    const { rerender } = renderHook(({ enabled }) => useInboxArrivals(onArrival, enabled), {
      wrapper,
      initialProps: { enabled: false },
    });
    act(() => platform.inbox.deliver('500-0-emma.epub', 'emma'));
    await Promise.resolve();
    expect(onArrival).not.toHaveBeenCalled();

    rerender({ enabled: true });
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await waitFor(() => expect(onArrival).toHaveBeenCalledTimes(1));

    platform.inbox.entries.clear();
    act(() => document.dispatchEvent(new Event('visibilitychange')));
    await new Promise((r) => setTimeout(r, 10));
    expect(onArrival).toHaveBeenCalledTimes(1);
  });

  it('shows inbox names without their ordering prefix', () => {
    expect(inboxDisplayName('1734771234567-12-Pride_and_Prejudice.epub')).toBe(
      'Pride_and_Prejudice.epub',
    );
    expect(inboxDisplayName('plain.epub')).toBe('plain.epub');
  });
});
