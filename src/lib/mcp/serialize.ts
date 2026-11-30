/**
 * Firestore values <-> plain JSON, a stable stringify for hashing, and a
 * readable diff for previews. Pure, so it can be unit tested.
 */

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

interface TimestampLike {
  toDate(): Date;
}

function isTimestampLike(v: unknown): v is TimestampLike {
  return !!v && typeof v === 'object' && typeof (v as any).toDate === 'function' && 'seconds' in (v as any);
}

/** Firestore data -> JSON. Timestamps and Dates become {"__type":"timestamp","iso":...}. */
export function encodeValue(value: unknown): Json {
  if (value === undefined || value === null) return null;
  if (value instanceof Date) return { __type: 'timestamp', iso: value.toISOString() };
  if (isTimestampLike(value)) return { __type: 'timestamp', iso: value.toDate().toISOString() };
  if (Array.isArray(value)) return value.map((v) => encodeValue(v));
  if (typeof value === 'object') {
    const v = value as any;
    if (typeof v.path === 'string' && typeof v.id === 'string' && v.firestore) {
      return { __type: 'ref', path: v.path };
    }
    if (typeof v.latitude === 'number' && typeof v.longitude === 'number' && Object.keys(v).length <= 2) {
      return { __type: 'geo', lat: v.latitude, lng: v.longitude };
    }
    const out: Record<string, Json> = {};
    for (const [k, inner] of Object.entries(v)) {
      if (inner === undefined) continue;
      out[k] = encodeValue(inner);
    }
    return out;
  }
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  return value as Json;
}

/**
 * JSON -> Firestore data. `makeTimestamp` builds the SDK's Timestamp so this
 * module stays free of firebase-admin imports.
 */
export function decodeValue(value: Json, makeTimestamp: (d: Date) => unknown = (d) => d): unknown {
  if (Array.isArray(value)) return value.map((v) => decodeValue(v, makeTimestamp));
  if (value && typeof value === 'object') {
    if (value.__type === 'timestamp' && typeof value.iso === 'string') return makeTimestamp(new Date(value.iso));
    if (value.__type === 'geo' || value.__type === 'ref') return value; // not used by config docs; kept as-is
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(value)) out[k] = decodeValue(inner, makeTimestamp);
    return out;
  }
  return value;
}

/** JSON.stringify with sorted object keys, so equal data hashes equally. */
export function stableStringify(value: unknown): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === 'object') {
      return Object.keys(v as object)
        .sort()
        .reduce<Record<string, unknown>>((acc, k) => {
          const inner = (v as Record<string, unknown>)[k];
          if (inner !== undefined) acc[k] = norm(inner);
          return acc;
        }, {});
    }
    return v;
  };
  return JSON.stringify(norm(value));
}

export interface DiffEntry {
  path: string;
  change: 'added' | 'removed' | 'changed';
  before?: unknown;
  after?: unknown;
}

const MAX_SHOWN = 400;

function preview(v: unknown): unknown {
  if (v === undefined) return undefined;
  const s = JSON.stringify(v);
  if (s === undefined) return v;
  return s.length > MAX_SHOWN ? `${s.slice(0, MAX_SHOWN)}… (${s.length} chars)` : v;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Items in a list that carry an id (form sections and fields) are matched by id. */
function idOf(v: unknown): string | undefined {
  return isPlainObject(v) && typeof v.id === 'string' ? v.id : undefined;
}

/** Field-by-field differences between two JSON values. */
export function diffJson(before: unknown, after: unknown, path = '', out: DiffEntry[] = []): DiffEntry[] {
  if (stableStringify(before) === stableStringify(after)) return out;
  const at = path || '(document)';

  if (before === undefined || before === null) {
    if (after !== undefined && after !== null) out.push({ path: at, change: 'added', after: preview(after) });
    return out;
  }
  if (after === undefined || after === null) {
    out.push({ path: at, change: 'removed', before: preview(before) });
    return out;
  }

  if (isPlainObject(before) && isPlainObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
    for (const k of keys) diffJson(before[k], after[k], path ? `${path}.${k}` : k, out);
    return out;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const allHaveIds = [...before, ...after].every((v) => idOf(v) !== undefined);
    if (allHaveIds) {
      const beforeIds = before.map(idOf) as string[];
      const afterIds = after.map(idOf) as string[];
      for (const item of after) {
        const id = idOf(item)!;
        const prev = before.find((b) => idOf(b) === id);
        diffJson(prev, item, `${path}[id=${id}]`, out);
      }
      for (const item of before) {
        const id = idOf(item)!;
        if (!afterIds.includes(id)) out.push({ path: `${path}[id=${id}]`, change: 'removed', before: preview(item) });
      }
      const kept = afterIds.filter((id) => beforeIds.includes(id));
      const keptBefore = beforeIds.filter((id) => afterIds.includes(id));
      if (kept.join('|') !== keptBefore.join('|')) {
        out.push({ path: `${path} (order)`, change: 'changed', before: keptBefore, after: kept });
      }
      return out;
    }
    const scalars = [...before, ...after].every((v) => v === null || typeof v !== 'object');
    if (scalars) {
      out.push({ path: at, change: 'changed', before: preview(before), after: preview(after) });
      return out;
    }
    const n = Math.max(before.length, after.length);
    for (let i = 0; i < n; i++) diffJson(before[i], after[i], `${path}[${i}]`, out);
    return out;
  }

  out.push({ path: at, change: 'changed', before: preview(before), after: preview(after) });
  return out;
}
