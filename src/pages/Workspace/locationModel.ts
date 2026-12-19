import type { ConnectionSummary } from '@shared/types';

/**
 * The Open Connection connected last. A Connection with no connect time (the
 * list was read before its status event) sorts first, so a timed one wins.
 */
export function mostRecentlyConnected(connections: readonly ConnectionSummary[]): ConnectionSummary | null {
  let best: ConnectionSummary | null = null;
  for (const c of connections) {
    if (c.status !== 'connected') continue;
    if (!best || (c.connectedAt ?? '') > (best.connectedAt ?? '')) best = c;
  }
  return best;
}
