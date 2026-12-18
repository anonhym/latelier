import React from 'react';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { confirmDestructive } from '../../utils/confirm';
import { deleteUnreviewedTitle, notesCount } from './noteProposalView';
import { refreshUnreviewedNotes } from './unreviewedNotesStore';

/**
 * "Delete unreviewed Notes" (X31 §6.3): after an app confirm, one action
 * removes every Unreviewed Note an Agent saved. Notes the user kept, edited or
 * wrote are not touched. Resolves true when they were deleted.
 */
export function useDeleteUnreviewed(tokenId: string, agent: string, count: number): { busy: boolean; run: () => Promise<boolean> } {
  const [busy, setBusy] = React.useState(false);
  const inFlight = React.useRef(false);
  const run = React.useCallback(async (): Promise<boolean> => {
    if (inFlight.current) return false;
    const yes = await confirmDestructive({
      title: deleteUnreviewedTitle(count, agent),
      body: 'This cannot be undone. Notes you kept or wrote yourself stay.',
      confirmLabel: 'Delete',
      focusCancel: true,
    });
    if (!yes) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      const { deleted } = await api.notes.deleteUnreviewed({ tokenId });
      notify.success(`Deleted ${notesCount(deleted)}`);
      return true;
    } catch (err) {
      notify.error(getErrorMessage(err, 'Could not delete the notes.'));
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
      void refreshUnreviewedNotes();
    }
  }, [tokenId, agent, count]);
  return { busy, run };
}
