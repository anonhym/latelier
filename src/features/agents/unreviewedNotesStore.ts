import { api } from '../../api/atelier';
import { createListStore } from './listStore';

/**
 * Every Agent's Unreviewed Notes (X31 §6), read once by `useUnreviewedNotesSync`
 * in the Workspace and listed again whenever main says a Note changed. Needs
 * you groups them by Agent; the Agent page takes its count from here, so a
 * Keep or a Delete shows at once.
 */
const store = createListStore({
  label: 'Unreviewed Notes',
  read: () => api.notes.listUnreviewed({}),
  onChanged: (cb) => api.notes.onChanged(() => cb()),
});

export const useUnreviewedNotes = store.use;
export const refreshUnreviewedNotes = store.refresh;
export const useUnreviewedNotesSync = store.useSync;
export const resetUnreviewedNotesStore = store.reset;
