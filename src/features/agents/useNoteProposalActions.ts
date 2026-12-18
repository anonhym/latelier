import React from 'react';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { confirmDestructive } from '../../utils/confirm';
import type { AgentNoteProposal, AgentProposalSavedFor } from '@shared/types';
import { notesCount, noteProposalCount, noteProposalTarget, savedForChoice, declineAllTitle } from './noteProposalView';
import { refreshNoteProposals } from './noteProposalStore';

const CHANGED = 'This Proposal changed while you were reviewing it. Review it again.';
const DECIDED = 'This Proposal was already decided.';

export interface NoteProposalActions {
  busy: boolean;
  /** A decision was refused because the Proposal changed after it was shown (only when `inlineChanged` keeps the notice for the caller). */
  changed: boolean;
  clearChanged: () => void;
  /** Save ticked: the ticked fields become Notes for `savedFor`, every other pending line is declined. Resolves true when it was decided. */
  decide: (acceptFields: string[], savedFor: AgentProposalSavedFor) => Promise<boolean>;
  /** Not now: pending becomes later. */
  later: () => Promise<boolean>;
  /** Move back: later becomes pending. */
  reopen: () => Promise<boolean>;
  /** Decline all, after an app confirm. Resolves true when it was declined. */
  declineAll: () => Promise<boolean>;
}

/**
 * Deciding a Note Proposal (X31 §5.5). Each decision lists the Note Proposals
 * again, so every surface follows; a refusal (one decided elsewhere) says why
 * and lists again too.
 */
export function useNoteProposalActions(proposal: AgentNoteProposal, options: { inlineChanged?: boolean } = {}): NoteProposalActions {
  const [busy, setBusy] = React.useState(false);
  const [changed, setChanged] = React.useState(false);
  const inlineChanged = options.inlineChanged === true;
  // One decision at a time: a second one asked before the first settles is dropped.
  const inFlight = React.useRef(false);
  const id = proposal.id;
  const familyId = proposal.familyId;
  const updatedAt = proposal.updatedAt;
  const target = noteProposalTarget(proposal.dbName, proposal.collection);
  const pending = noteProposalCount(proposal);

  const run = React.useCallback(async (work: () => Promise<void>, failure: string): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      await work();
      return true;
    } catch (err) {
      if (isIpcError(err) && err.code === 'CONFLICT') {
        const decided = (err.details as { reason?: string } | undefined)?.reason === 'decided';
        if (decided) notify.error(DECIDED);
        else {
          // A Proposal that changed after the user looked is refused: they decide on what they see.
          setChanged(true);
          if (!inlineChanged) notify.error(CHANGED);
        }
      } else notify.error(getErrorMessage(err, failure));
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
      void refreshNoteProposals();
    }
  }, [inlineChanged]);

  const decide = React.useCallback(
    (acceptFields: string[], savedFor: AgentProposalSavedFor) =>
      run(async () => {
        const result = await api.agentNoteProposals.decide({ id, updatedAt, acceptFields, savedFor: savedForChoice(familyId, savedFor) });
        if (result.accepted > 0) {
          notify.success(target, { title: `${notesCount(result.accepted)} saved${savedFor === 'family' && familyId !== null ? ' for the Family' : ''}` });
        }
      }, 'Could not save the notes.'),
    [run, id, familyId, target, updatedAt],
  );
  const later = React.useCallback(() => run(() => api.agentNoteProposals.later({ id }).then(() => undefined), 'Could not put the notes off.'), [run, id]);
  const reopen = React.useCallback(
    () => run(() => api.agentNoteProposals.reopen({ id }).then(() => undefined), 'Could not move the notes back.'),
    [run, id],
  );
  const declineAll = React.useCallback(async () => {
    if (inFlight.current) return false;
    const yes = await confirmDestructive({
      title: declineAllTitle(pending),
      body: `Nothing is saved on ${target}. The Agent can propose notes again.`,
      confirmLabel: 'Decline all',
      focusCancel: true,
    });
    if (!yes) return false;
    // Nothing is ticked, so the save target is never used; the Connection is valid for every Proposal.
    return run(() => api.agentNoteProposals.decide({ id, updatedAt, acceptFields: [], savedFor: 'connection' }).then(() => undefined), 'Could not decline the notes.');
  }, [run, id, pending, target, updatedAt]);

  const clearChanged = React.useCallback(() => setChanged(false), []);
  return { busy, changed, clearChanged, decide, later, reopen, declineAll };
}
