/**
 * Hybrid logical clock (Kulkarni et al., 2014): wall-clock time, a counter
 * for changes in the same millisecond or behind a clock that ran ahead, and
 * the device, so no two devices ever stamp the same time.
 *
 * A device's clock never goes back, and never falls behind a time it has
 * received: a change made after seeing another always sorts after it, even
 * when the devices' clocks disagree.
 */
export interface Hlc {
  /** Unix time in ms. */
  wall: number;
  count: number;
  node: string;
}

/** As text that sorts as the times do: wall and count in fixed-width base 36, then the node. */
export function formatHlc({ wall, count, node }: Hlc): string {
  return `${wall.toString(36).padStart(9, '0')}.${count.toString(36).padStart(4, '0')}.${node}`;
}

export function parseHlc(text: string): Hlc | null {
  const match = /^([0-9a-z]{9})\.([0-9a-z]{4})\.([0-9a-z]+)$/.exec(text);
  if (!match) return null;
  return { wall: parseInt(match[1]!, 36), count: parseInt(match[2]!, 36), node: match[3]! };
}

/** The time of a change made at `now` (ms), after the clock's `last` time. */
export function tick(last: Hlc | null, now: number, node: string): Hlc {
  const wall = Math.max(Math.floor(now), last?.wall ?? 0);
  return { wall, count: last && wall === last.wall ? last.count + 1 : 0, node };
}

/** The clock after receiving `remote`: never behind it, so the next tick is after it. */
export function receive(last: Hlc | null, remote: Hlc, node: string): Hlc {
  if (!last || remote.wall > last.wall || (remote.wall === last.wall && remote.count > last.count))
    return { wall: remote.wall, count: remote.count, node };
  return last;
}

/** A new device id: 64 random bits in base 36. */
export function newNode(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(36).padStart(2, '0')).join('');
}
