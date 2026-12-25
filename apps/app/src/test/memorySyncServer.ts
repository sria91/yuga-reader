import type { SyncOp, SyncTransport } from '../sync/protocol.ts';

/**
 * A sync server in memory, as the real one behaves: one account's log of
 * ops, appended to by pushes and read from a cursor. It doesn't merge;
 * devices do. `pageSize` keeps pulls paged, as the real server's are.
 *
 * A `scrambled` transport delivers each page backwards and the previous
 * page again, as retries and a server with several writers may: devices must
 * agree however their ops arrive.
 */
export function memorySyncServer(pageSize = 7) {
  const log: SyncOp[] = [];
  let offline = false;
  const check = () => {
    if (offline) throw new Error('offline');
  };
  return {
    log,
    /** While set, every request fails. */
    setOffline(value: boolean) {
      offline = value;
    },
    transport(scrambled = false): SyncTransport {
      return {
        async push(ops) {
          check();
          log.push(...structuredClone(ops));
        },
        async pull(cursor) {
          check();
          const from = cursor ? Number(cursor) : 0;
          const page = log.slice(from, from + pageSize);
          const to = from + page.length;
          const ops = structuredClone(
            scrambled
              ? [...log.slice(Math.max(0, from - pageSize), from), ...page].reverse()
              : page,
          );
          return { ops, cursor: String(to), more: to < log.length };
        },
      };
    },
  };
}
