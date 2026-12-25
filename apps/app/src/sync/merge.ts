/**
 * How a field's values merge (ADR-0012). Every rule here is a total order on
 * (value, time), and merging keeps the greatest: so devices that have seen the
 * same changes agree, whatever order the changes came in and however often.
 */
import type { Json, SyncOp } from './protocol.ts';

/** A field's value and when it was set. */
export interface Versioned {
  hlc: string;
  value: Json;
}

/**
 * The furthest point reached in a book. It only moves forward; `reset` is
 * the time the book was last marked unread ('' if never), and a later reset
 * beats any point reached before it.
 */
export interface Furthest {
  cfi: string | null;
  pct: number;
  reset: string;
}

/** Fields that keep the greatest value rather than the latest. */
const isFurthest = (entity: string, field: string) => entity === 'reading' && field === 'furthest';

export function asFurthest(value: Json): Furthest {
  const v = (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<
    string,
    Json
  >;
  return {
    cfi: typeof v.cfi === 'string' ? v.cfi : null,
    pct: typeof v.pct === 'number' && Number.isFinite(v.pct) ? v.pct : 0,
    reset: typeof v.reset === 'string' ? v.reset : '',
  };
}

/** Negative, zero or positive as `a` is before, the same as, or past `b`. */
export function compareFurthest(a: Furthest, b: Furthest): number {
  if (a.reset !== b.reset) return a.reset < b.reset ? -1 : 1;
  return a.pct - b.pct;
}

/**
 * Whether `incoming` replaces `current`. The latest time wins; for the
 * furthest point, the later reset and then the point further on, with the
 * time breaking ties. An equal time is the same change: it doesn't replace.
 */
export function wins(entity: string, field: string, incoming: Versioned, current?: Versioned) {
  if (!current) return true;
  if (isFurthest(entity, field)) {
    const order = compareFurthest(asFurthest(incoming.value), asFurthest(current.value));
    if (order) return order > 0;
  }
  return incoming.hlc > current.hlc;
}

/** JSON with object keys sorted, so equal values are equal text. */
export function canonical(value: Json): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v,
  );
}

export const fieldId = (op: { entity: string; key: string; field: string }) =>
  `${op.entity}\u0000${op.key}\u0000${op.field}`;

/** Merges ops into a state (field id → versioned value), in place. */
export function mergeOps(state: Map<string, Versioned>, ops: Iterable<SyncOp>) {
  for (const op of ops) {
    const id = fieldId(op);
    if (wins(op.entity, op.field, op, state.get(id)))
      state.set(id, { hlc: op.hlc, value: op.value });
  }
  return state;
}
