import { useMemo } from 'react';
import { usePlatform } from '../platform/PlatformContext.tsx';
import { createLibrary, type Library } from './library.ts';

export function useLibrary(): Library {
  const platform = usePlatform();
  return useMemo(() => createLibrary(platform), [platform]);
}
