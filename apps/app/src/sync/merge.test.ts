import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { formatHlc, parseHlc, receive, tick } from './hlc.ts';
import { canonical, mergeOps, type Versioned } from './merge.ts';
import type { SyncOp } from './protocol.ts';

describe('hybrid logical clock', () => {
  it('formats times that sort as they compare, and parses them back', () => {
    fc.assert(
      fc.property(
        fc.record({ wall: fc.nat(2 ** 45), count: fc.nat(1000), node: fc.constantFrom('a', 'b') }),
        fc.record({ wall: fc.nat(2 ** 45), count: fc.nat(1000), node: fc.constantFrom('a', 'b') }),
        (x, y) => {
          const order = x.wall - y.wall || x.count - y.count || (x.node < y.node ? -1 : 1);
          const text = formatHlc(x) < formatHlc(y) ? -1 : 1;
          if (x.wall !== y.wall || x.count !== y.count || x.node !== y.node)
            expect(Math.sign(order)).toBe(text);
          expect(parseHlc(formatHlc(x))).toEqual(x);
        },
      ),
    );
  });

  it('never goes back, even when the wall clock does', () => {
    let last = tick(null, 1000, 'a');
    for (const now of [1000, 999, 500, 1001, 1001]) {
      const next = tick(last, now, 'a');
      expect(formatHlc(next) > formatHlc(last)).toBe(true);
      last = next;
    }
  });

  it('ticks after any time it has received', () => {
    const remote = { wall: 5000, count: 3, node: 'b' };
    const seen = receive(tick(null, 1000, 'a'), remote, 'a');
    expect(formatHlc(tick(seen, 1000, 'a')) > formatHlc(remote)).toBe(true);
  });
});

/** Ops for a few fields, each with its own time, as devices would make them. */
const opsArb = fc
  .array(
    fc.record({
      field: fc.constantFrom(
        ['book', 'h1', 'title'],
        ['book', 'h1', 'tags'],
        ['annotation', 'a1', 'note'],
        ['reading', 'h1', 'furthest'],
      ),
      wall: fc.nat(50),
      node: fc.constantFrom('a', 'b', 'c'),
      pct: fc.nat(100),
      reset: fc.constantFrom('', '00000000a.0000.a', '00000000b.0000.b'),
    }),
    { maxLength: 30 },
  )
  .map((raw) => {
    // One op per time: a device never stamps two changes alike.
    const seen = new Set<string>();
    return raw.flatMap(({ field: [entity, key, field], wall, node, pct, reset }, i): SyncOp[] => {
      const hlc = formatHlc({ wall, count: i, node });
      if (seen.has(hlc)) return [];
      seen.add(hlc);
      const value =
        field === 'furthest' ? { cfi: `cfi-${pct}`, pct, reset } : `${node}:${wall}:${i}`;
      return [{ entity: entity as SyncOp['entity'], key: key!, field: field!, hlc, value }];
    });
  });

const merged = (ops: SyncOp[]) =>
  [...mergeOps(new Map<string, Versioned>(), ops)]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, v]) => [id, v.hlc, canonical(v.value)]);

describe('merging', () => {
  it('gives the same state whatever order ops arrive in (commutative)', () => {
    fc.assert(
      fc.property(
        opsArb.chain((ops) =>
          fc.tuple(fc.constant(ops), fc.shuffledSubarray(ops, { minLength: ops.length })),
        ),
        ([ops, shuffled]) => {
          expect(merged(shuffled)).toEqual(merged(ops));
        },
      ),
    );
  });

  it('changes nothing when ops arrive again (idempotent)', () => {
    fc.assert(
      fc.property(opsArb, fc.nat(), (ops, n) => {
        const repeats = ops.filter((_, i) => (i + n) % 3 === 0);
        expect(merged([...ops, ...repeats, ...ops])).toEqual(merged(ops));
      }),
    );
  });

  it('agrees however the ops are split between devices (convergent)', () => {
    fc.assert(
      fc.property(opsArb, fc.array(fc.nat(2)), (ops, owners) => {
        // Each device merges its part, then the others' parts in another order.
        const parts = [0, 1, 2].map((d) => ops.filter((_, i) => (owners[i] ?? 0) === d));
        const states = [0, 1, 2].map((d) =>
          merged([
            ...parts[d]!,
            ...parts
              .filter((_, j) => j !== d)
              .reverse()
              .flat(),
          ]),
        );
        expect(states[1]).toEqual(states[0]);
        expect(states[2]).toEqual(states[0]);
      }),
    );
  });

  it('keeps the latest value of an ordinary field', () => {
    const op = (hlc: string, value: string): SyncOp => ({
      entity: 'book',
      key: 'h',
      field: 'title',
      hlc,
      value,
    });
    const [winner] = merged([op('00000000b.0000.a', 'new'), op('00000000a.0000.b', 'old')]);
    expect(winner!.slice(1)).toEqual(['00000000b.0000.a', '"new"']);
  });

  it('keeps the furthest point, unless the book was marked unread since', () => {
    const op = (hlc: string, pct: number, reset = ''): SyncOp => ({
      entity: 'reading',
      key: 'h',
      field: 'furthest',
      hlc,
      value: { cfi: `c${pct}`, pct, reset },
    });
    const point = (ops: SyncOp[]) => JSON.parse(merged(ops)[0]![2]!).pct;
    // Reading an earlier chapter later doesn't take the furthest point back.
    expect(point([op('00000000a.0000.a', 80), op('00000000b.0000.b', 20)])).toBe(80);
    // Marking it unread does, and reading on from there counts.
    const reset = '00000000c.0000.a';
    expect(point([op('00000000a.0000.a', 80), op(reset, 0, reset)])).toBe(0);
    expect(point([op('00000000d.0000.b', 10, reset), op('00000000a.0000.a', 80)])).toBe(10);
  });
});
