import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createFakeLibraryPlatform, createFakePlatform } from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { LibraryScreen } from './LibraryScreen.tsx';

const EMMA = {
  emma: { title: 'Emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
  pride: { title: 'Pride and Prejudice' },
};

describe('LibraryScreen', () => {
  it('shows platform info from the adapter', async () => {
    await renderWithProviders(<LibraryScreen />);
    expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
    expect(await screen.findByText('desktop · testos · core 0.0.0-test')).toBeInTheDocument();
  });

  it('asks for a folder first, then scans it and shows its books', async () => {
    const platform = await createFakePlatform(EMMA);
    platform.source.put('Austen/emma.epub', 'emma');
    platform.source.put('broken.epub', 'garbage');
    await renderWithProviders(<LibraryScreen />, platform);

    await userEvent.click(await screen.findByRole('button', { name: 'Choose folder' }));

    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(screen.getByText('Jane Austen')).toBeInTheDocument();
    expect(screen.getByTestId('library-folder-name')).toHaveTextContent('Books');
    expect(screen.getByRole('status')).toHaveTextContent('1 book added · 1 couldn’t be read.');
    expect(screen.getByText('broken.epub: not a ZIP archive')).toBeInTheDocument();
  });

  it('stays on the folder prompt when the picker is cancelled', async () => {
    const platform = await createFakePlatform(EMMA);
    platform.source.pickName = null;
    await renderWithProviders(<LibraryScreen />, platform);
    await userEvent.click(await screen.findByRole('button', { name: 'Choose folder' }));
    expect(screen.getByText('Choose your library folder')).toBeInTheDocument();
    expect(platform.source.reads).toEqual([]);
  });

  it('scans a chosen folder on start, and again on Rescan', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    await renderWithProviders(<LibraryScreen />, platform);
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();

    platform.source.put('pride.epub', 'pride');
    platform.source.files.delete('emma.epub');
    await userEvent.click(screen.getByRole('button', { name: 'Rescan' }));

    expect(await screen.findByRole('button', { name: /^Pride and Prejudice/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Emma/ })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent(
      '1 book added · 1 no longer in the folder.',
    );
  });

  it('says when a scan finds nothing new', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, {});
    await renderWithProviders(<LibraryScreen />, platform);
    expect(await screen.findByText('No books found')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Library is up to date.'),
    );
  });

  it('asks for permission again instead of scanning, then scans', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    platform.source.permission = 'prompt';
    await renderWithProviders(<LibraryScreen />, platform);

    const allow = await screen.findByRole('button', { name: 'Allow access to “Books”' });
    expect(screen.queryByRole('button', { name: 'Rescan' })).not.toBeInTheDocument();
    expect(platform.source.reads).toEqual([]);

    await userEvent.click(allow);
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
  });

  it('explains browsers that forget folders between visits', async () => {
    const platform = await createFakeLibraryPlatform(EMMA, { 'emma.epub': 'emma' });
    platform.source.permission = 'prompt';
    platform.source.remembersAccess = false;
    await renderWithProviders(<LibraryScreen />, platform);
    expect(await screen.findByRole('button', { name: 'Choose “Books” again' })).toBeInTheDocument();
    expect(screen.getByText(/can’t keep access to a folder between visits/)).toBeInTheDocument();
  });
});
