import { cutName } from './namespaceGuard.ts';

/**
 * The one pipeline `collection_stats` runs (X27 §17.9). App-built: an Agent's
 * own `$collStats` stays refused, and this never passes through the guards.
 */
export const COLL_STATS_PIPELINE: ReadonlyArray<Readonly<Record<string, unknown>>> = Object.freeze([
  Object.freeze({ $collStats: Object.freeze({ storageStats: Object.freeze({}) }) }),
]);

/** The only figures that leave main. A figure the server did not report is absent, never zero. */
export interface CollectionStats {
  count?: number;
  size?: number;
  avgObjSize?: number;
  storageSize?: number;
  nindexes?: number;
  totalIndexSize?: number;
  /** Index name to bytes, keyed by a prototype-less object so an index named `__proto__` stays a key. */
  indexSizes: Record<string, number>;
}

function figure(value: unknown): number | undefined {
  // `Number.isFinite` does not coerce: a string, null or NaN is not a figure.
  return Number.isFinite(value) ? (value as number) : undefined;
}

function sum(total: number | undefined, value: number | undefined): number | undefined {
  return value === undefined ? total : (total ?? 0) + value;
}

/**
 * Folds the `$collStats` replies (one per shard on a sharded collection) into
 * one set of figures: counts and sizes add up, the index count is the largest
 * (every shard has the same indexes), and the average is recomputed from the
 * totals. `ns`, `host`, `localTime`, `wiredTiger`, `indexDetails` and anything
 * else in a reply is never read.
 */
export function foldCollStats(replies: readonly unknown[]): CollectionStats {
  let count: number | undefined;
  let size: number | undefined;
  let storageSize: number | undefined;
  let totalIndexSize: number | undefined;
  let nindexes: number | undefined;
  const merged = new Map<string, number>();
  for (const reply of replies) {
    const stats = (reply as { storageStats?: unknown } | null)?.storageStats;
    if (typeof stats !== 'object' || stats === null) continue;
    const s = stats as Record<string, unknown>;
    count = sum(count, figure(s.count));
    size = sum(size, figure(s.size));
    storageSize = sum(storageSize, figure(s.storageSize));
    totalIndexSize = sum(totalIndexSize, figure(s.totalIndexSize));
    const indexes = figure(s.nindexes);
    if (indexes !== undefined) nindexes = Math.max(nindexes ?? 0, indexes);
    const sizes = s.indexSizes;
    if (typeof sizes === 'object' && sizes !== null) {
      for (const [name, bytes] of Object.entries(sizes)) {
        const value = figure(bytes);
        if (value === undefined) continue;
        const key = cutName(name);
        merged.set(key, (merged.get(key) ?? 0) + value);
      }
    }
  }
  const indexSizes: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const name of [...merged.keys()].sort((a, b) => a.localeCompare(b))) indexSizes[name] = merged.get(name)!;
  // Built in the order the tool documents, with the index sizes last.
  const out: Partial<CollectionStats> = {};
  if (count !== undefined) out.count = count;
  if (size !== undefined) out.size = size;
  if (count !== undefined && size !== undefined) out.avgObjSize = count === 0 ? 0 : Math.round(size / count);
  if (storageSize !== undefined) out.storageSize = storageSize;
  if (nindexes !== undefined) out.nindexes = nindexes;
  if (totalIndexSize !== undefined) out.totalIndexSize = totalIndexSize;
  return { ...out, indexSizes };
}
