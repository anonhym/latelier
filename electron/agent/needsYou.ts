import type { AgentConnectionRequest, AgentProposal, AgentProposalBacker } from '@shared/types';

/**
 * What needs the user while L'Atelier may be in the background (X30 §8): the
 * same items the Needs you list draws, as main sees them. A Connection with
 * requests is one entry however many sessions asked, and only a `pending`
 * Proposal counts; one set aside as `later` is listed apart and not counted.
 */
export interface NeedsYouEntry {
  /** `connection:{id}` or `proposal:{id}`: the same entry stays the same entry across pushes. */
  key: string;
  kind: 'connection' | 'proposal';
  /** Who asked; never empty. Untrusted text. */
  agent: string;
  /** The Connection's name for a `connection` entry; empty for a Proposal. Untrusted text. */
  connectionName: string;
}

export type RequestFacts = Pick<AgentConnectionRequest, 'connectionId' | 'connectionName' | 'tokenName' | 'lastAt'>;
export type ProposalFacts = Pick<AgentProposal, 'id' | 'status'> & { backers: ReadonlyArray<Pick<AgentProposalBacker, 'tokenName'>> };

const UNNAMED_AGENT = 'An Agent';

/** Every open request and `pending` Proposal as the notifier counts them. Order is not significant. */
export function needsYouEntries(requests: readonly RequestFacts[], proposals: readonly ProposalFacts[]): NeedsYouEntry[] {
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
  return entries;
}

/** The dock badge: one per Connection with requests, plus each `pending` Proposal. */
export function needsYouCount(requests: readonly RequestFacts[], proposals: readonly ProposalFacts[]): number {
  return needsYouEntries(requests, proposals).length;
}

export interface NeedsYouNotice {
  key: string;
  title: string;
  body: string;
}

/** An Agent chooses its own name and a Connection's name is the user's: cut at a length a banner shows, and no control characters. */
const NAME_MAX = 60;

export function notificationText(raw: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return flat.length > NAME_MAX ? `${flat.slice(0, NAME_MAX - 1)}…` : flat;
}

function bodyFor(entry: NeedsYouEntry): string {
  const agent = notificationText(entry.agent) || UNNAMED_AGENT;
  if (entry.kind === 'connection') return `${agent} asks you to open ${notificationText(entry.connectionName) || 'a Connection'}`;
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
