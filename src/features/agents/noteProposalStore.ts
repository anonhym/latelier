import { api } from '../../api/atelier';
import { createListStore } from './listStore';

/**
 * The open Note Proposals (X31 §5.5), read once by `useNoteProposalSync` in the
 * Workspace and listed again on every `agentNoteProposals:changed-event`. The
 * badge, Needs you and the toasts read this one copy, so they cannot disagree.
 */
const store = createListStore({
  label: 'Note Proposals',
  read: () => api.agentNoteProposals.list({ status: 'open' }),
  onChanged: (cb) => api.agentNoteProposals.onChanged(() => cb()),
});

export const useOpenNoteProposals = store.use;
export const refreshNoteProposals = store.refresh;
export const useNoteProposalSync = store.useSync;
export const resetNoteProposalStore = store.reset;
