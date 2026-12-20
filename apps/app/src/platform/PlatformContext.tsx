import { createContext, useContext, type ReactNode } from 'react';
import type { PlatformAdapter } from './types.ts';

const PlatformContext = createContext<PlatformAdapter | null>(null);

export function PlatformProvider({
  adapter,
  children,
}: {
  adapter: PlatformAdapter;
  children: ReactNode;
}) {
  return <PlatformContext value={adapter}>{children}</PlatformContext>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function usePlatform(): PlatformAdapter {
  const adapter = useContext(PlatformContext);
  if (!adapter) throw new Error('usePlatform must be used inside <PlatformProvider>');
  return adapter;
}
