import type { WorkspaceTab } from '@shared/types';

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
