import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/render.tsx';
import { LibraryScreen } from './LibraryScreen.tsx';

describe('LibraryScreen', () => {
  it('shows the empty state', () => {
    renderWithProviders(<LibraryScreen />);
    expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();
    expect(screen.getByText('Your library is empty')).toBeInTheDocument();
  });

  it('shows platform info from the adapter', async () => {
    renderWithProviders(<LibraryScreen />);
    expect(await screen.findByText('desktop · testos · core 0.0.0-test')).toBeInTheDocument();
  });
});
