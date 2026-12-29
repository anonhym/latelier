import { isDormant } from '../../state/connections';
import type { ConnectionSummary } from '@shared/types';

export interface NavigatorRoots {
  /** Connected, connecting or failed. */
  open: ConnectionSummary[];
  /** No live client: those with a tab first, then the pinned ones without. */
  closed: ConnectionSummary[];
}

/**
 * The Connections that get a root in the navigator (W01 §16.3): the ones in
 * use, not every saved one. Each group keeps the order `connections` had. A
 * closed Connection that has a tab and a pin is listed once, with the tabs.
 */
export function navigatorRoots(
  connections: readonly ConnectionSummary[],
  withTabs: ReadonlySet<string>,
  pinnedIds: ReadonlySet<string>,
): NavigatorRoots {
  const closed = connections.filter((c) => isDormant(c));
  return {
    open: connections.filter((c) => !isDormant(c)),
    closed: [
      ...closed.filter((c) => withTabs.has(c.id)),
      ...closed.filter((c) => !withTabs.has(c.id) && pinnedIds.has(c.id)),
    ],
  };
}
