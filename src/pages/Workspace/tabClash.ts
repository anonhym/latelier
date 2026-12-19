import type { WorkspaceTab } from '@shared/types';
import { tabLabel } from './tabActions';

/** The name a tab shows before any qualifier: the collection, the script's title, or `Server`. */
export function tabBareName(tab: WorkspaceTab): string {
  return tab.kind === 'script' ? tab.state.title || 'Script' : tab.kind === 'server' ? 'Server' : tab.collection || '(empty)';
}

/**
 * The database a collection tab names to tell itself apart, or null while its
 * name is unique. Only a clash *inside one Connection* counts: the Connection
 * header already says which of two Connections a tab belongs to, so the same
 * name across Connections is not ambiguous.
 */
export function tabDbSuffix(tab: WorkspaceTab, allTabs: readonly WorkspaceTab[]): string | null {
  if (tab.kind !== 'collection') return null;
  const bare = tabBareName(tab);
  const clash = allTabs.some((t) => t.id !== tab.id && t.connectionId === tab.connectionId && tabBareName(t) === bare);
  return clash ? tab.dbName : null;
}

/**
 * The Connection a tab names to tell itself apart from a tab of another
 * Connection that reads the same, or null while its label is unique. It runs
 * after the database suffix: two collection tabs clashing inside one Connection
 * are already told apart by their database, and only a clash that survives that
 * (two Server tabs, or `accounts` open under two Connections) names the Connection.
 * A Connection whose name is not known yet is never named.
 */
export function tabConnSuffix(
  tab: WorkspaceTab,
  allTabs: readonly WorkspaceTab[],
  connectionName: string | null | undefined,
): string | null {
  if (!connectionName) return null;
  const label = tabLabel(tab, allTabs);
  const clash = allTabs.some((t) => t.connectionId !== tab.connectionId && tabLabel(t, allTabs) === label);
  return clash ? connectionName : null;
}
