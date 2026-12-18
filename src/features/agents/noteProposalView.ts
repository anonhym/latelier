import type { AgentNoteLineStatus, AgentNoteProposal, AgentNoteProposalLine, AgentNoteSubmitSummary, AgentProposalSavedFor, Note } from '@shared/types';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/**
 * What every surface shows of a Note Proposal and of an Agent's Unreviewed
 * Notes (X31 §5.5, §6, §7), as plain strings and rows. Every name, field path
 * and text in them came from an Agent: callers draw them as text only.
 */

/** "1 note" or "3 notes". */
export function notesCount(n: number): string {
  return `${n} ${n === 1 ? 'note' : 'notes'}`;
}

/** `shop.orders`, or `shop` for the Notes of a Database. */
export function noteProposalTarget(dbName: string, collection: string): string {
  return collection === '' ? dbName : `${dbName}.${collection}`;
}

/** The lines still waiting for a decision. */
export function noteProposalCount(p: Pick<AgentNoteProposal, 'lines'>): number {
  return p.lines.filter((l) => l.status === 'pending').length;
}

/** What a line is named in the review: its field, or the thing the Note sits on when the field is empty. */
export function lineLabel(field: string, collection: string): string {
  if (field !== '') return field;
  return collection === '' ? 'Database' : 'Collection';
}

/**
 * What the Note Proposal contract adds to each line: the Family's own Note for
 * the target, and where the Notes are best saved. Read through this type until
 * `shared/types.ts` carries them.
 */
export interface LineExtras {
  familyCurrent?: string | null;
  suggestedSavedFor?: AgentProposalSavedFor;
}

/** One row of the review: the Note now beside the Note proposed. */
export interface ReviewRow {
  /** '' for the Collection's or Database's own Note: what `acceptFields` carries. */
  field: string;
  label: string;
  /** The Note in effect now; null when there is none. */
  now: string | null;
  /** The Family's own Note, shown only when it differs from the one in effect now. */
  familyNow: string | null;
  /** The Agent's text; null when it could not be read. */
  proposed: string | null;
  /** The Note in effect now already says it: nothing to save. */
  obsolete: boolean;
  /** Not saveable: obsolete, or its text could not be read. */
  disabled: boolean;
}

function familyNote(line: AgentNoteProposalLine & LineExtras): string | null {
  const family = line.familyCurrent ?? null;
  return family !== null && family !== (line.current?.text ?? null) ? family : null;
}

/** Where the radio starts: the proposal's suggestion, else the Family. */
export function suggestedSavedFor(p: Pick<AgentNoteProposal, 'lines'>): AgentProposalSavedFor {
  return (p.lines[0] as (AgentNoteProposalLine & LineExtras) | undefined)?.suggestedSavedFor ?? 'family';
}

/** The lines the user still decides, and the ones that went obsolete (shown muted), in the Agent's order. */
export function reviewRows(p: Pick<AgentNoteProposal, 'lines' | 'collection'>): ReviewRow[] {
  return p.lines
    .filter((l) => l.status === 'pending' || l.status === 'obsolete')
    .map((l) => {
      const obsolete = l.status === 'obsolete';
      return {
        field: l.field,
        label: lineLabel(l.field, p.collection),
        now: l.current?.text ?? null,
        familyNow: familyNote(l as AgentNoteProposalLine & LineExtras),
        proposed: l.text,
        obsolete,
        disabled: obsolete || l.text === null,
      };
    });
}

/** Every row the user can save, ticked at first. */
export function initialTicked(rows: readonly ReviewRow[]): string[] {
  return rows.filter((r) => !r.disabled).map((r) => r.field);
}

/** Who the Notes are saved for: the Family when it was chosen and the Connection has one, else the Connection. */
export function savedForChoice(familyId: string | null, choice: AgentProposalSavedFor): AgentProposalSavedFor {
  return familyId !== null && choice === 'family' ? 'family' : 'connection';
}

/** The confirm's question for Decline all. */
export function declineAllTitle(count: number): string {
  return `Decline all ${count} proposed ${count === 1 ? 'note' : 'notes'}?`;
}

/** A field path as the session page names it: '' is the Collection's own Note. */
export function submitFieldText(field: string): string {
  return field === '' ? 'the collection' : field;
}

const SUBMIT_GROUPS: ReadonlyArray<{ status: AgentNoteSubmitSummary['items'][number]['status']; label: string }> = [
  { status: 'saved', label: 'Saved' },
  { status: 'waiting for the user', label: 'Waiting for you' },
  { status: 'unchanged', label: 'Unchanged' },
];

/** "Saved: a, b · Waiting for you: c · Unchanged: d"; a group with no field is left out. */
export function submitSummaryText(summary: AgentNoteSubmitSummary): string {
  return SUBMIT_GROUPS.map((g) => ({ g, fields: summary.items.filter((i) => i.status === g.status).map((i) => submitFieldText(i.field)) }))
    .filter((x) => x.fields.length > 0)
    .map((x) => `${x.g.label}: ${x.fields.join(', ')}`)
    .join(' · ');
}

const LINE_STATUS_WORDS: Record<AgentNoteLineStatus, string> = {
  pending: 'waiting for you',
  accepted: 'saved',
  declined: 'declined',
  obsolete: 'already the current note',
};

/** One line of the session page's Notes block: "orders.status: waiting for you". */
export function lineStatusText(line: Pick<AgentNoteProposalLine, 'field' | 'status'>, collection: string): string {
  return `${lineLabel(line.field, collection)}: ${LINE_STATUS_WORDS[line.status]}`;
}

/** One Agent's Unreviewed Notes, as a Needs you group. */
export interface UnreviewedGroup {
  tokenId: string;
  agent: string;
  count: number;
  /** The newest of the Notes' times. */
  at: string;
}

/** The Unreviewed Notes grouped by the Agent that saved them; newest group first. A Note with no author token is not an Agent's. */
export function unreviewedGroups(notes: readonly Pick<Note, 'authorTokenId' | 'authorName' | 'reviewed' | 'updatedAt'>[]): UnreviewedGroup[] {
  const groups = new Map<string, UnreviewedGroup>();
  for (const n of notes) {
    if (n.reviewed || n.authorTokenId === null) continue;
    const seen = groups.get(n.authorTokenId);
    if (seen) {
      seen.count += 1;
      if (compareCodeUnits(n.updatedAt, seen.at) > 0) seen.at = n.updatedAt;
      continue;
    }
    groups.set(n.authorTokenId, { tokenId: n.authorTokenId, agent: n.authorName || 'An Agent', count: 1, at: n.updatedAt });
  }
  return [...groups.values()].sort((a, b) => compareCodeUnits(b.at, a.at) || compareCodeUnits(a.tokenId, b.tokenId));
}

/** The sentence under an Unreviewed group row, after the Agent's name. */
export function unreviewedSentenceTail(count: number): string {
  return `saved ${notesCount(count)} you have not reviewed`;
}

/** The delete action's label on the Agent page. */
export function deleteUnreviewedLabel(count: number): string {
  return `Delete unreviewed Notes (${count})…`;
}

/** The delete confirm's question. */
export function deleteUnreviewedTitle(count: number, agent: string): string {
  return `Delete ${notesCount(count)} ${agent} saved without review?`;
}
