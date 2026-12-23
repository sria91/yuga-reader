import { useQuery } from '@tanstack/react-query';
import { useLibrary } from './useLibrary.ts';

/** Every collection, for the chips and the edit dialog. */
export function useCollections() {
  const library = useLibrary();
  return useQuery({ queryKey: ['collections'], queryFn: () => library.collections.list() });
}
