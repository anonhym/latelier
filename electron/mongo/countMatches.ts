import type { CollationOptions, Db, Hint } from 'mongodb';
import type { ReadPreferenceMode } from '@shared/types';
import { PROBE_TIMEOUT_MS } from './timeouts.ts';

/** Filter operators `countDocuments` (an aggregation `$match`) refuses. */
const MATCH_FORBIDDEN = new Set(['$where', '$near', '$nearSphere']);

export function usesMatchForbidden(node: unknown): boolean {
  if (node === null || typeof node !== 'object') return false;
  return Object.entries(node).some(([k, v]) => MATCH_FORBIDDEN.has(k) || usesMatchForbidden(v));
}

/**
 * How many documents a find, an `updateMany` or a `deleteMany` with this filter
 * matches. Those three take `$where`, `$near` and `$nearSphere`, so a count that
 * refused them would refuse a filter the operation itself accepts.
 *
 * Driver errors are thrown as they are: each caller classifies its own.
 */
export async function countMatches(
  db: Db,
  collection: string,
  filter: Record<string, unknown>,
  options: { collation?: CollationOptions; hint?: Hint; readPreference?: ReadPreferenceMode } = {},
): Promise<number> {
  if (!usesMatchForbidden(filter)) {
    return db.collection(collection).countDocuments(filter, { ...options, maxTimeMS: PROBE_TIMEOUT_MS });
  }
  // The legacy `count` command runs a find-style match, so it takes the
  // operators countDocuments' $match rejects.
  const { collation, hint, readPreference } = options;
  const res = await db.command(
    {
      count: collection,
      query: filter,
      maxTimeMS: PROBE_TIMEOUT_MS,
      ...(collation ? { collation } : {}),
      ...(hint ? { hint } : {}),
    },
    readPreference ? { readPreference } : undefined,
  );
  return res.n as number;
}
