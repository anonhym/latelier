import { matchesConnectionQuery } from './connectionStatus';
import type { ConnectionSummary } from '@shared/types';

export type SwitcherSectionId = 'pinned' | 'recent' | 'all' | 'matches';

export interface SwitcherSection {
  id: SwitcherSectionId;
  /** The header's text; `null` for search results, which have no header. */
  label: string | null;
  connections: ConnectionSummary[];
}

const RECENT_LIMIT = 5;

/** By name, then host, then id: names that differ only in case, or not at all, never trade places. */
function byName(a: ConnectionSummary, b: ConnectionSummary): number {
  return a.name.localeCompare(b.name) || a.host.localeCompare(b.host) || a.id.localeCompare(b.id);
}

/**
 * What the Switcher lists (X16 §13.3). With an empty search: Pinned, Recent,
 * and All, which repeats the rows of the other two so that it is always the
 * complete list. With a search: one flat run of the matches. A section with
 * nothing in it is left out.
 */
export function switcherSections(
  connections: readonly ConnectionSummary[],
  pinnedIds: ReadonlySet<string>,
  query: string,
): SwitcherSection[] {
  const sorted = [...connections].sort(byName);
  const sections: SwitcherSection[] =
    query.trim() === ''
      ? [
          { id: 'pinned', label: 'Pinned', connections: sorted.filter((c) => pinnedIds.has(c.id)) },
          {
            id: 'recent',
            label: 'Recent',
            // ISO-8601 UTC timestamps, so text order is time order. The sort
            // is stable: two used at the same instant stay in name order.
            connections: sorted
              .flatMap((c) => (c.lastUsedAt && !pinnedIds.has(c.id) ? [{ c, at: c.lastUsedAt }] : []))
              .sort((a, b) => b.at.localeCompare(a.at))
              .slice(0, RECENT_LIMIT)
              .map(({ c }) => c),
          },
          { id: 'all', label: 'All, A to Z', connections: sorted },
        ]
      : [{ id: 'matches', label: null, connections: sorted.filter((c) => matchesConnectionQuery(c, query)) }];
  return sections.filter((s) => s.connections.length > 0);
}
