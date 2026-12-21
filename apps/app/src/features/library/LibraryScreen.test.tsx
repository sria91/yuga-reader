import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createFakePlatform, fakeFile } from '../../test/fakePlatform.ts';
import { renderWithProviders } from '../../test/render.tsx';
import { LibraryScreen } from './LibraryScreen.tsx';

describe('LibraryScreen', () => {
  it('shows the empty state', async () => {
    await renderWithProviders(<LibraryScreen />);
    expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
    expect(await screen.findByText('Your library is empty')).toBeInTheDocument();
  });

  it('shows platform info from the adapter', async () => {
    await renderWithProviders(<LibraryScreen />);
    expect(await screen.findByText('desktop · testos · core 0.0.0-test')).toBeInTheDocument();
  });

  it('imports picked files and shows them', async () => {
    const platform = await createFakePlatform({
      emma: { title: 'Emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
    });
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByText('Your library is empty');

    await userEvent.upload(screen.getByTestId('import-input'), [
      fakeFile('emma.epub', 'emma'),
      fakeFile('broken.epub', 'garbage'),
    ]);

    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(screen.getByText('Jane Austen')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Imported 1 book · 1 could not be read.');
    expect(screen.getByText('broken.epub: not a ZIP archive')).toBeInTheDocument();
  });
});
