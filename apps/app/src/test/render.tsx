import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { PlatformProvider } from '../platform/PlatformContext.tsx';
import type { PlatformAdapter } from '../platform/types.ts';

export const fakePlatform: PlatformAdapter = {
  info: async () => ({ kind: 'desktop', os: 'testos', coreVersion: '0.0.0-test' }),
};

export function renderWithProviders(ui: ReactElement, adapter: PlatformAdapter = fakePlatform) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <PlatformProvider adapter={adapter}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </PlatformProvider>,
  );
}
