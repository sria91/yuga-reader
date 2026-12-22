import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { PlatformProvider } from '../platform/PlatformContext.tsx';
import type { PlatformAdapter } from '../platform/types.ts';
import { createFakePlatform } from './fakePlatform.ts';

export async function renderWithProviders(ui: ReactElement, adapter?: PlatformAdapter) {
  const platform = adapter ?? (await createFakePlatform());
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    platform,
    ...render(
      <PlatformProvider adapter={platform}>
        <QueryClientProvider client={client}>{ui}</QueryClientProvider>
      </PlatformProvider>,
    ),
  };
}
