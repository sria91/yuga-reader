import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { App, BACK_AGAIN_MS } from './App.tsx';
import { createLibrary } from './library/library.ts';
import { createFakeLibraryPlatform } from './test/fakePlatform.ts';
import { renderWithProviders } from './test/render.tsx';

/** A library with a book, on a platform with a back gesture (Android's). */
async function android() {
  const platform = await createFakeLibraryPlatform(
    { emma: { title: 'Emma' } },
    { 'emma.epub': 'emma' },
  );
  await createLibrary(platform).scan();
  let onBack: (() => void) | null = null;
  const exit = vi.fn(async () => {});
  Object.assign(platform, {
    backButton: {
      listen(handler: () => void) {
        onBack = handler;
        return () => (onBack = null);
      },
      exit,
    },
  });
  await renderWithProviders(<App />, platform);
  await screen.findByRole('button', { name: /^Emma/ });
  const back = () => act(() => onBack!());
  return { back, exit };
}

describe('the back gesture', () => {
  it('closes the app from the library only when made twice in a row', async () => {
    const { back, exit } = await android();
    back();
    expect(await screen.findByText('Swipe back again to close Yuga Reader')).toBeInTheDocument();
    expect(exit).not.toHaveBeenCalled();
    back();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('asks again once too long has passed', async () => {
    const { back, exit } = await android();
    const now = vi.spyOn(Date, 'now');
    now.mockReturnValue(1_000);
    back();
    now.mockReturnValue(1_000 + BACK_AGAIN_MS + 1);
    back();
    expect(exit).not.toHaveBeenCalled();
    now.mockRestore();
  });

  it('closes what was opened last, then leaves the screen for the library', async () => {
    const { back, exit } = await android();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reading statistics' }));
    expect(await screen.findByRole('heading', { name: 'Reading statistics' })).toBeInTheDocument();
    back();
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Edit details' }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    back();
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    back();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await userEvent.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.getByRole('region', { name: 'Selected books' })).toBeInTheDocument();
    back();
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Selected books' })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText('Swipe back again to close Yuga Reader')).not.toBeInTheDocument();
    expect(exit).not.toHaveBeenCalled();
  });
});
