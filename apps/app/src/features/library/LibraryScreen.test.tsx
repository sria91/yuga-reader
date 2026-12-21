import { act, screen } from '@testing-library/react';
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

  it('imports files dropped anywhere in the window', async () => {
    const platform = await createFakePlatform({ emma: { title: 'Emma' } });
    await renderWithProviders(<LibraryScreen />, platform);
    await screen.findByText('Your library is empty');

    drag('dragenter', [fakeFile('emma.epub', 'emma')]);
    expect(screen.getByTestId('drop-overlay')).toHaveTextContent('Drop books to import');
    const drop = drag('drop', [fakeFile('emma.epub', 'emma')]);

    expect(drop.defaultPrevented).toBe(true);
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /^Emma/ })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Imported 1 book.');
  });

  it('hides the overlay when the drag leaves the window', async () => {
    await renderWithProviders(<LibraryScreen />);
    await screen.findByText('Your library is empty');
    drag('dragenter', []);
    drag('dragenter', []); // entering a child element
    drag('dragleave', []);
    expect(screen.getByTestId('drop-overlay')).toBeInTheDocument();
    drag('dragleave', []);
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
  });

  it('ignores drags that carry no files', async () => {
    await renderWithProviders(<LibraryScreen />);
    await screen.findByText('Your library is empty');
    const enter = drag('dragenter', [], ['text/plain']);
    expect(enter.defaultPrevented).toBe(false);
    expect(screen.queryByTestId('drop-overlay')).not.toBeInTheDocument();
  });
});

/** jsdom has no DataTransfer: a minimal stand-in carrying `files`. */
function drag(type: string, files: File[], types = ['Files']) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', {
    value: { types, files, items: [], dropEffect: 'none' },
  });
  act(() => {
    window.dispatchEvent(event);
  });
  return event;
}
