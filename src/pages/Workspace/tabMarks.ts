import type { WorkspaceTab } from '@shared/types';

/** Whether the tab holds pipeline edits that have not been saved (what closing it asks about). */
export function tabUnsaved(tab: WorkspaceTab): boolean {
  return tab.kind === 'collection' && tab.state.aggregation?.dirty === true;
}

/** Whether the tab's query or pipeline came from an Agent and has not been run by the user since. */
export function tabAgentSeeded(tab: WorkspaceTab): boolean {
  return tab.kind === 'collection' && (tab.state.agentSeeded === true || tab.state.aggregation?.agentSeeded === true);
}
