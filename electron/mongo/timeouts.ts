/**
 * One source for every `maxTimeMS` bound the mongo services apply. Kept as
 * per-operation `maxTimeMS` rather than a handle-level `timeoutMS` — see
 * specs/X18-deepening-seams.md §6 for the empirical reason that rejection
 * still holds (wrong error shape, and it overrides an explicit per-call
 * value instead of deferring to it).
 *
 * Three classes, not one number: a stats probe, an interactive op and a
 * structural admin op legitimately need different slack, and collapsing
 * them either makes the fast path sluggish or the slow path trigger-happy.
 */

/**
 * An operation the user is waiting on right now: find/findOne/explain, an
 * aggregation Run, or a document write. For find, explain and a Run it is only
 * the default: Query time limit in Settings replaces it (X01 §4). 30s is long enough to survive an
 * unindexed scan of a medium collection but short enough that an
 * unresponsive server surfaces to the user instead of pinning an IPC
 * handler and a pool connection indefinitely.
 */
export const QUERY_TIMEOUT_MS = 30_000;

/**
 * A cheap, disposable probe: a count, or a stage preview that fires on
 * every edit rather than an explicit Run. These compete for the same
 * connection as the interactive op above and their result is worth little
 * if slow, so they give up well before it does.
 */
export const PROBE_TIMEOUT_MS = 5_000;

/**
 * Server-side metadata: index/collection stats, schema sampling, and the
 * admin user/role commands. These read small, already-materialized
 * structures rather than scanning collection data, so a tight bound still
 * catches a hung server without punishing a normal call.
 */
export const STATS_TIMEOUT_MS = 3_000;

/**
 * A structural admin op — drop a collection or a whole database — that can
 * legitimately run long on a large namespace (WiredTiger has to free every
 * page). Still bounded, because unbounded means an unresponsive server
 * holds the IPC handler open forever, but with far more slack than an
 * interactive query.
 */
export const ADMIN_LONG_TIMEOUT_MS = 120_000;

/** How long past its limit an operation still waits for the server to say it stopped it. */
const SOCKET_GRACE_MS = 5_000;

/**
 * The driver options that make `limitMs` what really ends an operation.
 *
 * `maxTimeMS` alone does not: the Connection's socket timeout (30 s by
 * default) closes a socket the server is silent on, which it is while it works,
 * so an operation allowed 120 s would die at 30 as a network error. A write
 * carries on after that, so the user is told it failed when it did not. A
 * Connection whose socket timeout is 0 never closes one, and keeps that.
 *
 * The driver takes `socketTimeoutMS` per call but does not declare it on its
 * option types, and drops it for a cursor's `getMore`: a caller that reads rows
 * asks for them in one batch, or sets it on the cursor as `exportToFile` does.
 */
export function queryBounds(
  limitMs: number,
  connectionSocketTimeoutMs: number,
): { maxTimeMS: number; socketTimeoutMS: number } {
  return {
    maxTimeMS: limitMs,
    socketTimeoutMS:
      connectionSocketTimeoutMs === 0 ? 0 : Math.max(connectionSocketTimeoutMs, limitMs + SOCKET_GRACE_MS),
  };
}
