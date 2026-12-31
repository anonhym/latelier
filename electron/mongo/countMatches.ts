import type { CollationOptions, Db, Hint } from 'mongodb';
import type { ReadPreferenceMode } from '@shared/types';
import { PROBE_TIMEOUT_MS, queryBounds } from './timeouts.ts';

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
 * It reads with the Connection's read preference and read concern, unless
 * `options.readPreference` names another member.
 *
 * Driver errors are thrown as they are: each caller classifies its own.
 */
export async function countMatches(
  db: Db,
  collection: string,
  filter: Record<string, unknown>,
  options: { collation?: CollationOptions; hint?: Hint; readPreference?: ReadPreferenceMode } = {},
): Promise<number> {
  const target = db.collection(collection);
  const bounds = queryBounds(PROBE_TIMEOUT_MS, db.client.options.socketTimeoutMS);
  if (!usesMatchForbidden(filter)) return target.countDocuments(filter, { ...options, ...bounds });
  // The legacy `count` command runs a find-style match, so it takes the
  // operators countDocuments' $match rejects. `Collection.count` rather than
  // `Db.command`, which drops a per-call socket timeout and inherits neither
  // read preference nor read concern.
  return target.count(filter, { ...options, ...bounds });
}
