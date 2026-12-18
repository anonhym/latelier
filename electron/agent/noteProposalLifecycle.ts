import type { AgentNoteProposalStatus } from '@shared/types';

/**
 * The life of a Note Proposal (X31 §5.5) and what a `submit_notes` item does
 * (X31 §5.4), kept free of SQLite and the clock so every rule is tested on
 * its own. X28's Proposal has its own module: the two kinds share the
 * pending/later states and the 30 days, nothing else.
 */

/** A Note Proposal stays open this long after the Agent last touched it. */
export const NOTE_PROPOSAL_TTL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/** How many open Note Proposals one Agent may hold at once, counted apart from X28's. */
export const MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN = 20;

export const OPEN_NOTE_STATUSES = ['pending', 'later'] as const satisfies readonly AgentNoteProposalStatus[];

/** The user's three choices and the one the app applies on its own. Decline all is a decide with no line ticked. */
export type NoteProposalEvent = 'later' | 'reopen' | 'decide' | 'expire';

export function isOpen(status: AgentNoteProposalStatus): boolean {
  return status === 'pending' || status === 'later';
}

/**
 * The status `event` moves `current` to, or null when it may not: a decided
 * or expired Proposal never moves again, Not now applies only to a pending
 * one, and only a later one can be reopened.
 */
export function nextStatus(current: AgentNoteProposalStatus, event: NoteProposalEvent): AgentNoteProposalStatus | null {
  if (!isOpen(current)) return null;
  switch (event) {
    case 'later':
      return current === 'pending' ? 'later' : null;
    case 'reopen':
      return current === 'later' ? 'pending' : null;
    case 'decide':
      return 'decided';
    case 'expire':
      return 'expired';
  }
}

/** When a Proposal last touched at `updatedAt` expires: 30 days later, as ISO-8601. Each touch moves it. */
export function expiresAt(updatedAt: string): string {
  return new Date(Date.parse(updatedAt) + NOTE_PROPOSAL_TTL_DAYS * DAY_MS).toISOString();
}

/** Whether a Proposal that expires at `expires` has expired at `nowMs`. The instant itself counts as expired. */
export function isExpired(nowMs: number, expires: string): boolean {
  return nowMs >= Date.parse(expires);
}

/**
 * Whether a line says what the target's visible Note already says: then
 * there is nothing left to decide. Compared after trimming, as a Note is
 * stored; a target with no visible Note is never matched.
 */
export function lineIsObsolete(lineText: string, currentVisibleText: string | null): boolean {
  return currentVisibleText !== null && lineText.trim() === currentVisibleText.trim();
}

export interface NoteSweepRow {
  status: AgentNoteProposalStatus;
  expiresAt: string;
  /** Whether the Proposal's Connection still exists. */
  connectionExists: boolean;
}

/**
 * The event the app applies to a Proposal when it is listed or read: `expire`
 * once it is open and its Connection is gone or its 30 days are up,
 * otherwise none. The Agent's session ending, an unshare or Agent Access
 * going off do not touch it.
 */
export function sweepEvent(row: NoteSweepRow, nowMs: number): 'expire' | null {
  if (!isOpen(row.status)) return null;
  if (!row.connectionExists || isExpired(nowMs, row.expiresAt)) return 'expire';
  return null;
}

/**
 * What one submitted item does: `unchanged` when it says what the visible
 * Note already says, `save` when §6.2 lets this Agent save it now, otherwise
 * a `line` of its Proposal.
 */
export function submitItemAction(item: { text: string; current: string | null; canSaveDirectly: boolean }): 'unchanged' | 'save' | 'line' {
  if (lineIsObsolete(item.text, item.current)) return 'unchanged';
  return item.canSaveDirectly ? 'save' : 'line';
}

/** A call needs a new Proposal when it has a line to file and the Agent holds no open one for the target. */
export function needsNewProposal(facts: { hasOpenForTarget: boolean; anyLine: boolean }): boolean {
  return facts.anyLine && !facts.hasOpenForTarget;
}

/** Whether a new Proposal would pass the cap. Only a new one counts: lines added to an open one never do. */
export function limitReached(openCount: number): boolean {
  return openCount >= MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN;
}
