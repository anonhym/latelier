import { displayName } from './safeText.ts';
import type { AgentConnectionRequest, AgentNoteProposal, AgentProposal, AgentProposalBacker } from '@shared/types';

/**
 * What needs the user while L'Atelier may be in the background (X30 §8): the
 * same items the Needs you list draws, as main sees them. A Connection with
 * requests is one entry however many sessions asked, and only a `pending`
 * Proposal or Note Proposal counts; one set aside as `later` is listed apart
 * and not counted, and neither is an Agent's Unreviewed Notes (already saved).
 */
export interface NeedsYouEntry {
  /** `connection:{id}`, `proposal:{id}` or `note-proposal:{id}`: the same entry stays the same entry across pushes. */
  key: string;
  kind: 'connection' | 'proposal' | 'note-proposal';
  /** Who asked: the name the user gave the token, never empty. */
  agent: string;
  /** The Connection's name for a `connection` entry; empty for a Proposal. Untrusted text. */
  connectionName: string;
}

export type RequestFacts = Pick<AgentConnectionRequest, 'connectionId' | 'connectionName' | 'tokenName' | 'lastAt'>;
export type ProposalFacts = Pick<AgentProposal, 'id' | 'status'> & { backers: ReadonlyArray<Pick<AgentProposalBacker, 'tokenName'>> };

export type NoteProposalFacts = Pick<AgentNoteProposal, 'id' | 'status' | 'tokenName'>;

const UNNAMED_AGENT = 'An Agent';

/** Every open request and `pending` Proposal as the notifier counts them. Order is not significant. */
export function needsYouEntries(
  requests: readonly RequestFacts[],
  proposals: readonly ProposalFacts[],
  noteProposals: readonly NoteProposalFacts[] = [],
): NeedsYouEntry[] {
  // The newest request names its Connection's entry, as the list does.
  const newest = new Map<string, RequestFacts>();
  for (const r of requests) {
    const seen = newest.get(r.connectionId);
    if (!seen || r.lastAt > seen.lastAt) newest.set(r.connectionId, r);
  }
  const entries: NeedsYouEntry[] = [];
  for (const [connectionId, r] of newest) {
    entries.push({ key: `connection:${connectionId}`, kind: 'connection', agent: r.tokenName || UNNAMED_AGENT, connectionName: r.connectionName });
  }
  for (const p of proposals) {
    if (p.status !== 'pending') continue;
    entries.push({ key: `proposal:${p.id}`, kind: 'proposal', agent: p.backers[0]?.tokenName || UNNAMED_AGENT, connectionName: '' });
  }
  for (const p of noteProposals) {
    if (p.status !== 'pending') continue;
    entries.push({ key: `note-proposal:${p.id}`, kind: 'note-proposal', agent: p.tokenName || UNNAMED_AGENT, connectionName: '' });
  }
  return entries;
}

/** The dock badge: one per Connection with requests, plus each `pending` Proposal and Note Proposal. */
export function needsYouCount(
  requests: readonly RequestFacts[],
  proposals: readonly ProposalFacts[],
  noteProposals: readonly NoteProposalFacts[] = [],
): number {
  return needsYouEntries(requests, proposals, noteProposals).length;
}

export interface NeedsYouNotice {
  key: string;
  title: string;
  body: string;
}

/** A name is cut here, by code point, so a banner shows a short line. */
const NAME_MAX = 60;

const MARKUP: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };

/**
 * A token name or a Connection name made fit for an OS notification: each run
 * of control, format (zero-width, bidi override), separator and unassigned
 * characters becomes one space (`displayName`), the rest is cut at 60 code
 * points without splitting a surrogate pair, and `&`, `<` and `>` are
 * escaped, since some desktops parse a notification body as markup.
 */
export function notificationText(raw: string): string {
  const points = [...displayName(raw, Number.MAX_SAFE_INTEGER)];
  const cut = points.length > NAME_MAX ? `${points.slice(0, NAME_MAX - 1).join('')}\u2026` : points.join('');
  return cut.replace(/[&<>]/g, (c) => MARKUP[c]!);
}

function bodyFor(entry: NeedsYouEntry): string {
  const agent = notificationText(entry.agent) || UNNAMED_AGENT;
  if (entry.kind === 'connection') return `${agent} asks you to open ${notificationText(entry.connectionName) || 'a Connection'}`;
  if (entry.kind === 'note-proposal') return `${agent} proposes Notes`;
  return `${agent} proposes a Reference Rule`;
}

/**
 * The notices to show now: one per entry that was not there at the last look
 * (`previous`), and none when the preference is off or the window has focus.
 * `previous` is advanced by the caller on every look, shown or not, so an
 * item that arrived while the preference was off never fires later.
 */
export function notificationsFor(
  previous: ReadonlySet<string>,
  entries: readonly NeedsYouEntry[],
  focused: boolean,
  enabled: boolean,
): NeedsYouNotice[] {
  if (!enabled || focused) return [];
  return entries.filter((e) => !previous.has(e.key)).map((e) => ({ key: e.key, title: "L'Atelier", body: bodyFor(e) }));
}
