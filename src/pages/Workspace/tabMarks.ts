import type { WorkspaceTab } from '@shared/types';
import { scriptUnsaved } from '../../state/savedScript';

/** Whether the tab differs from what was saved: pipeline edits (closing asks about those), or a linked script's. */
export function tabUnsaved(tab: WorkspaceTab): boolean {
  if (tab.kind === 'script') return scriptUnsaved(tab.state);
  return tab.kind === 'collection' && tab.state.aggregation?.dirty === true;
}

/** Whether the tab's query or pipeline came from an Agent and has not been run by the user since. */
export function tabAgentSeeded(tab: WorkspaceTab): boolean {
  return tab.kind === 'collection' && (tab.state.agentSeeded === true || tab.state.aggregation?.agentSeeded === true);
}
