import type { WorkspaceTab } from '@shared/types';

/** One Connection's tabs in the overflow list. */
export interface OverflowGroup {
  connectionId: string;
  /** The Connection's name; a Connection that has not loaded yet reads `(unresolved connection)`. */
  name: string;
  color: string | null;
  tabs: { id: string; label: string; pinned: boolean }[];
}

/**
 * The tab list that opens from the strip's count (W01 §14.4): every stored tab,
 * grouped by Connection, in the order the strip draws them, including the tabs
 * of a collapsed group and any the strip has scrolled out of sight. A group
 * with no tab is left out.
 */
export function overflowGroups(
  groups: readonly {
    connectionId: string;
    connection: { name: string; color: string } | null;
    tabs: readonly WorkspaceTab[];
  }[],
  labelOf: (tab: WorkspaceTab) => string,
): OverflowGroup[] {
  return groups
    .filter((g) => g.tabs.length > 0)
    .map((g) => ({
      connectionId: g.connectionId,
      name: g.connection?.name ?? '(unresolved connection)',
      color: g.connection?.color ?? null,
      tabs: g.tabs.map((t) => ({ id: t.id, label: labelOf(t), pinned: t.pinned })),
    }));
}

/** The count on the strip's list button: `1 tab`, `9 tabs`. */
export function tabCountLabel(count: number): string {
  return `${count} ${count === 1 ? 'tab' : 'tabs'}`;
}
