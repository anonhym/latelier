/**
 * The ceilings a Find runs under, worded for the person reading the Query
 * bar. The main process enforces them (`electron/ipc/prefKeys.ts` for the time
 * limit, `DEFAULT_MAX_EJSON_BYTES` in `electron/mongo/ejson.ts`);
 * `tests/unit/query-caps.spec.ts` pins these to the same numbers, so the
 * sentence can't drift from what actually stops a query.
 */
const MAX_RESULT_MB = 50;

/** Query time limit's choices in Settings, in seconds (X01 §4). */
export const QUERY_TIME_LIMIT_OPTIONS: readonly number[] = [10, 30, 60, 120];
export const DEFAULT_QUERY_TIME_LIMIT = 30;

export function limitExplanation(timeLimitSeconds: number): string {
  return `Total across all pages. Queries stop after ${timeLimitSeconds} s; results over ${MAX_RESULT_MB} MB are refused.`;
}

/** "limit N" for a limit that is really applied, `null` when the query has none. */
export function limitChipText(limit: number | null): string | null {
  return limit === null ? null : `limit ${limit}`;
}
