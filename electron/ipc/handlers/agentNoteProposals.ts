import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc';
import type { Router } from '../router.ts';
import { zodValidator } from '../validators.ts';
import { MAX_NOTES_PER_CALL } from '../../agent/noteSubmitInput.ts';
import type { AgentNoteProposalService } from '../../services/AgentNoteProposalService.ts';

const IdInput = z.strictObject({ id: z.string().uuid() });
const ListInput = z.strictObject({
  status: z.enum(['open', 'decided', 'all']).optional(),
  sessionId: z.string().uuid().optional(),
  tokenId: z.string().uuid().optional(),
});
// A Proposal holds at most one line per target, and a call adds at most MAX_NOTES_PER_CALL; the bound only stops an unbounded list.
const DecideInput = z.strictObject({
  id: z.string().uuid(),
  acceptFields: z.array(z.string().max(4096)).max(MAX_NOTES_PER_CALL * 20),
  savedFor: z.enum(['connection', 'family']),
});

/**
 * Note Proposals (X31 §9). The renderer names a Proposal by id and, to save,
 * which lines and for whom: main reads the text from the stored lines, never
 * from the renderer. `decide` is the only path that writes a Note from a
 * Proposal, and it adds no power `notes:set` does not already give. No
 * channel takes a secret.
 */
export function registerAgentNoteProposalsChannels(router: Router, svc: AgentNoteProposalService): void {
  router.register(IPC_CHANNELS.agentNoteProposalsList, zodValidator(ListInput), (query) => svc.list(query));
  router.register(IPC_CHANNELS.agentNoteProposalsDecide, zodValidator(DecideInput), (input) => svc.decide(input));
  router.register(IPC_CHANNELS.agentNoteProposalsLater, zodValidator(IdInput), ({ id }) => svc.later(id));
  router.register(IPC_CHANNELS.agentNoteProposalsReopen, zodValidator(IdInput), ({ id }) => svc.reopen(id));
}
