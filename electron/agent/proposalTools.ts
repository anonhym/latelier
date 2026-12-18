import { wrap } from './envelope.ts';
import { assertTargetAllowed } from './namespaceGuard.ts';
import { assertProposalFields, type GetProposalInput, type ProposeInput } from './proposalInput.ts';
import type { ToolContext, ToolOutcome } from './tools.ts';

/** X28 §4: the two Proposal tools. Neither reads a document. */

/** What every accepted proposal call answers, new, joined or repeated alike, so an Agent cannot learn another proposed the pair. */
export const PROPOSED_TEXT = "Proposed. The user will review it in L'Atelier; nothing changes until they accept it.";

/**
 * `propose_reference_rule`, checks in X28 §4.1's order: the gates (a closed
 * shared Connection is refused NOT_OPEN, which the runner may turn into X29's
 * question), both namespaces, the field paths, then the service's checks 4–8.
 * Synchronous on purpose: the runner writes the Proposal and its Read Log
 * row in the same tick the checks ran, so no other call can slip between.
 * The answer carries only app-written text and the app's own id: no name the
 * Agent sent comes back, so nothing needs the untrusted-data envelope.
 */
export function runProposeReferenceRule(input: ProposeInput, ctx: ToolContext): ToolOutcome {
  ctx.gate.assertConnection(input.connectionId);
  assertTargetAllowed(input.sourceDb, input.sourceCollection);
  assertTargetAllowed(input.targetDb, input.targetCollection);
  assertProposalFields(input);
  // The write is the runner's to make, with the Read Log row, in one transaction.
  const { id, commit, afterCommit } = ctx.proposals.propose(ctx.session, input);
  return { text: `${PROPOSED_TEXT}\n${JSON.stringify({ proposalId: id })}`, count: 1, commit, afterCommit };
}

/**
 * `get_proposal`: the status, and once accepted who the rule was saved for.
 * Only a backer's token sees it; for any other it reads as unknown. It names
 * no Connection, so no gate but the token's applies, and it reads nothing.
 * A Note Proposal (X31 §5.4) answers with its status and each line's field
 * and status, only to the token that filed it, and never with a Note's text;
 * any other id falls through to X28's answer, which refuses an unknown one,
 * so another Agent's Note Proposal reads exactly like none.
 */
export function runGetProposal(input: GetProposalInput, ctx: ToolContext): ToolOutcome {
  const notes = ctx.noteProposals.statusFor(ctx.session.tokenId, input.proposalId);
  if (notes !== null) {
    // The field paths are the Agent's own text: they go inside the envelope.
    return { text: wrap(JSON.stringify({ proposalId: input.proposalId, kind: 'notes', status: notes.status, lines: notes.lines })), count: 1 };
  }
  const { status, savedFor } = ctx.proposals.statusFor(ctx.session.tokenId, input.proposalId);
  const body = status === 'accepted' && savedFor !== null ? { proposalId: input.proposalId, status, savedFor } : { proposalId: input.proposalId, status };
  return { text: JSON.stringify(body), count: 1 };
}
