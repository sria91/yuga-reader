import { createLibrary, type Library } from '../library/library.ts';
import { syncOnce } from '../sync/engine.ts';
import type { SyncTransport } from '../sync/protocol.ts';
import { createFakeLibraryPlatform } from './fakePlatform.ts';
import type { memorySyncServer } from './memorySyncServer.ts';

export const BOOKS = {
  dune: {
    title: 'Dune',
    authors: [{ name: 'Frank Herbert', sortName: null, role: 'aut' }],
    series: { name: 'Dune Chronicles', index: 1 },
  },
  emma: { title: 'Emma', authors: [{ name: 'Jane Austen', sortName: null, role: 'aut' }] },
  hobbit: { title: 'The Hobbit' },
};
export const FILES = { 'a.epub': 'dune', 'b.epub': 'emma', 'c.epub': 'hobbit' };

/** A device with its own library of `files`, syncing through `server`. */
export async function device(
  server: ReturnType<typeof memorySyncServer> | null,
  files: Record<string, string> = FILES,
  {
    scrambled = false,
    transport,
  }: {
    scrambled?: boolean;
    /** Instead of the server: how this device syncs. */
    transport?: (library: Library) => Promise<SyncTransport>;
  } = {},
) {
  const platform = await createFakeLibraryPlatform(BOOKS, files);
  const library = createLibrary(platform);
  await library.scan();
  /** The book's id here: ids differ between devices, content hashes don't. */
  const id = async (text: string) =>
    (
      await platform.db.select<{ id: string }>('SELECT id FROM books WHERE content_hash = ?', [
        `hash:${text}`,
      ])
    )[0]!.id;
  const sync = async () =>
    syncOnce(library.sync, transport ? await transport(library) : server!.transport(scrambled));
  return { platform, library, id, sync };
}
