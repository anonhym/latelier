import type { AgentNoteSubmitSummary } from '@shared/types';
import { wrap } from './envelope.ts';
import { assertTargetAllowed } from './namespaceGuard.ts';
import { assertNoValues, checkNotes, type SubmitNotesInput } from './noteSubmitInput.ts';
import type { ToolContext, ToolOutcome } from './tools.ts';

/** The line every accepted `submit_notes` answer opens with, app-written and outside the envelope. */
export const NOTHING_WAITING_TEXT = 'Nothing waiting is in effect until the user accepts it.';

/**
 * `submit_notes` (X31 §5.4), checks in order: the gates (a closed shared
 * Connection is refused NOT_OPEN, which the runner may turn into X29's
 * question), the namespace, each item against X31 §3, the value scan over every
 * submitted name, path and text, then
 * the service's cap and effect. Synchronous on purpose: the runner writes the
 * Notes or the Proposal with the call's Read Log row in the same tick the
 * checks ran, so no other call can slip between. It reads no documents and
 * does not check that a field exists.
 */
export function runSubmitNotes(input: SubmitNotesInput, ctx: ToolContext): ToolOutcome {
  ctx.gate.assertConnection(input.connectionId);
  assertTargetAllowed(input.database, input.collection);
  const notes = checkNotes(input);
  const collection = input.collection ?? '';
  assertNoValues({ database: input.database, collection }, notes);
  const plan = ctx.noteProposals.submit(ctx.session, {
    connectionId: input.connectionId,
    database: input.database,
    collection,
    notes,
  });
  const fieldOf = (index: number): string => notes[index]!.field;
  const results = plan.results.map((r) =>
    fieldOf(r.index) === '' ? { index: r.index, status: r.outcome } : { index: r.index, field: fieldOf(r.index), status: r.outcome },
  );
  const summary: AgentNoteSubmitSummary = {
    items: plan.results.map((r) => ({ field: fieldOf(r.index), status: r.outcome })),
    proposalId: plan.proposalId,
  };
  // A field path echoes the Agent's own input, so the answer goes inside the envelope.
  const body = JSON.stringify(plan.proposalId === null ? { results } : { results, proposalId: plan.proposalId });
  return {
    text: `${NOTHING_WAITING_TEXT}\n${wrap(body)}`,
    count: notes.length,
    commit: plan.commit,
    afterCommit: plan.afterCommit,
    resultSummary: JSON.stringify(summary),
  };
}
