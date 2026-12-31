import type { AgentAccessState, AgentConnectionRequest, AgentNoteProposal, AgentProposal, AgentQueryRequest, AgentSessionInfo, Note } from '@shared/types';
import { shortId } from './activityRow';
import type { TimeZone } from '../../utils/dateTime';
import { ago } from './agentsTime';
import { noteProposalCount, noteProposalTarget, unreviewedGroups } from './noteProposalView';
import { proposalPairText, proposalWho, reviewSessionId } from './proposalView';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/**
 * One open request in Needs you (X30 §8): a Connection request or a Proposal.
 * `needsYouCount` is the one count behind the switch's badge (requests and
 * `pending` Proposals; a `later` one is listed apart and not counted),
 * `needsYouItems` merges them newest first, and `NeedsYouList` draws each by
 * its `kind`.
 */
export interface ConnectionRequestItem {
  kind: 'connection-request';
  key: string;
  sessionId: string;
  connectionId: string;
  /** Who asked: the Agent's name, never empty. Text only. */
  agent: string;
  connectionName: string;
  /** `waiting`: the call is paused in the Agent's host; `refused`: it came back refused. */
  outcome: AgentConnectionRequest['lastOutcome'];
  client: string | null;
  /** When the request last changed, for ordering. */
  at: string;
  /** "claude-code · ~/Projects/shop-api · 2m ago · find on shop.orders". Text only. */
  meta: string;
}

/** An open Proposal (X28): `pending` in the list, `later` under Not now. */
export interface ProposalItem {
  kind: 'proposal';
  /** `proposal:{id}`: never a request's key, whose session id is a UUID. */
  key: string;
  proposal: AgentProposal;
  status: 'pending' | 'later';
  /** The first backer's name. Text only. */
  agent: string;
  /** " proposes", or " and 1 other Agent propose". */
  rest: string;
  /** `orders.customerId → customers._id`. Text only. */
  pair: string;
  /** The first backer's session: where Review opens it; null when it was not kept. */
  sessionId: string | null;
  at: string;
  /** "claude-code · ~/Projects/shop-api · 2m ago". Text only. */
  meta: string;
}

/** An open Note Proposal (X31 §5.5): `pending` in the list, `later` under Not now. */
export interface NoteProposalItem {
  kind: 'note-proposal';
  /** `note-proposal:{id}`: never another kind's key. */
  key: string;
  proposal: AgentNoteProposal;
  status: 'pending' | 'later';
  /** The Agent's name, never empty. Text only. */
  agent: string;
  /** `shop.orders`, or `shop` for a Database's Notes. Text only. */
  target: string;
  /** The lines still waiting for a decision. */
  count: number;
  at: string;
  /** "claude-code · ~/Projects/shop-api · 2m ago". Text only. */
  meta: string;
}

/** A Query request (X30 §20): an Agent asks the user to look at a query in a pre-filled, unrun tab. */
export interface QueryRequestItem {
  kind: 'query-request';
  /** `query:{id}`: never a request's key or a Proposal's. */
  key: string;
  request: AgentQueryRequest;
  sessionId: string;
  /** Who asked: the Agent's name, never empty. Text only. */
  agent: string;
  /** "a find" or "an aggregation". */
  what: string;
  /** `{db}.{collection}`. Text only. */
  namespace: string;
  at: string;
  /** "claude-code · ~/Projects/shop-api · 2m ago". Text only. */
  meta: string;
}

/**
 * One Agent's Unreviewed Notes (X31 §6): the Notes it saved without asking
 * that nobody has kept yet. Listed in Needs you, never counted by the badge.
 */
export interface UnreviewedNotesItem {
  kind: 'unreviewed-notes';
  /** `unreviewed:{tokenId}`. */
  key: string;
  tokenId: string;
  /** The author's name, never empty. Text only. */
  agent: string;
  count: number;
  /** The newest of its Notes' times, for ordering. */
  at: string;
  /** "2m ago": when the newest of its Notes was saved. */
  meta: string;
}

export type NeedsYouItem = ConnectionRequestItem | ProposalItem | NoteProposalItem | UnreviewedNotesItem | QueryRequestItem;

/**
 * Every open request for one Connection, as the list draws them (X30 §19.7):
 * one item, however many sessions asked. Kept out of `NeedsYouItem`: the
 * toasts and a session page work on single requests.
 */
export interface ConnectionRequestGroup {
  kind: 'connection-group';
  /** `connection:{id}`: never a request's key (a session id, a NUL) or a Proposal's. */
  key: string;
  connectionId: string;
  /** Read from the newest request. Text only. */
  connectionName: string;
  /** Newest first. At least one. */
  requests: ConnectionRequestItem[];
  /** The newest request's time: where the group sits in the list. */
  newestAt: string;
}

/** What `NeedsYouList` draws: one entry per Connection with requests, and each open Proposal, Note Proposal, Unreviewed group and Query request. */
export type NeedsYouListItem = ConnectionRequestGroup | ProposalItem | NoteProposalItem | UnreviewedNotesItem | QueryRequestItem;

/** The set-aside items, under Not now. */
export type LaterItem = ProposalItem | NoteProposalItem;

/** What Needs you lists besides requests and Reference Proposals. */
export interface MoreNeedsYou {
  noteProposals?: readonly AgentNoteProposal[];
  /** Every Agent's Unreviewed Notes; grouped by author here. */
  unreviewedNotes?: readonly Note[];
  /** Per Agent token, how many stored Unreviewed Notes cannot be opened; they still need the user. */
  unreadableUnreviewed?: ReadonlyMap<string, number>;
}

/** `queryRequests` may be absent: a caller that has only Connection requests counts no Query request. */
type Requests = (Pick<AgentAccessState, 'connectionRequests'> & Partial<Pick<AgentAccessState, 'queryRequests'>>) | null;
type Sessions = ReadonlyArray<Pick<AgentSessionInfo, 'id' | 'folder'>>;

/**
 * The badge's count, as the list shows it: one per Connection with requests,
 * plus each `pending` Proposal and Note Proposal, and each Query request.
 * Unreviewed Notes are never counted: they are already saved, and keeping
 * them is not urgent.
 */
export function needsYouCount(state: Requests, proposals: readonly AgentProposal[], noteProposals: readonly AgentNoteProposal[] = []): number {
  const connections = new Set((state?.connectionRequests ?? []).map((r) => r.connectionId));
  return (
    connections.size +
    proposals.filter((p) => p.status === 'pending').length +
    noteProposals.filter((p) => p.status === 'pending').length +
    (state?.queryRequests?.length ?? 0)
  );
}

/** The badge's accessible text. */
export function needsYouLabel(n: number): string {
  return `${n} Agent ${n === 1 ? 'request' : 'requests'}`;
}

function target(req: AgentConnectionRequest): string | null {
  if (req.database && req.collection) return `${req.database}.${req.collection}`;
  return req.database ?? req.collection ?? null;
}

/** Client · folder · time · `{tool} on {db.collection}`, skipping what was not reported. */
export function requestMeta(req: AgentConnectionRequest, now: number, timeZone: TimeZone): string {
  const on = target(req);
  return [req.clientName, req.folder, ago(req.lastAt, now, timeZone), on ? `${req.lastTool} on ${on}` : req.lastTool]
    .filter((p): p is string => !!p)
    .join(' · ');
}

function requestItems(state: Requests, now: number, timeZone: TimeZone): ConnectionRequestItem[] {
  if (!state) return [];
  return state.connectionRequests.map((req) => ({
    kind: 'connection-request' as const,
    key: `${req.sessionId}\u0000${req.connectionId}`,
    sessionId: req.sessionId,
    connectionId: req.connectionId,
    agent: req.tokenName ?? 'An Agent',
    connectionName: req.connectionName,
    outcome: req.lastOutcome,
    client: req.clientName,
    at: req.lastAt,
    meta: requestMeta(req, now, timeZone),
  }));
}

/** "a find" or "an aggregation", as the sentence reads it. */
export function queryWhat(kind: AgentQueryRequest['kind']): string {
  return kind === 'aggregate' ? 'an aggregation' : 'a find';
}

function queryItems(state: Requests, now: number, timeZone: TimeZone): QueryRequestItem[] {
  return (state?.queryRequests ?? []).map((req) => ({
    kind: 'query-request' as const,
    key: `query:${req.id}`,
    request: req,
    sessionId: req.sessionId,
    agent: req.tokenName || 'An Agent',
    what: queryWhat(req.kind),
    namespace: `${req.database}.${req.collection}`,
    at: req.createdAt,
    meta: [req.clientName, req.folder, ago(req.createdAt, now, timeZone)].filter((x): x is string => !!x).join(' · '),
  }));
}

type OpenProposal = AgentProposal & { status: 'pending' | 'later' };

function isOpen(p: AgentProposal): p is OpenProposal {
  return p.status === 'pending' || p.status === 'later';
}

function toItem(p: OpenProposal, now: number, timeZone: TimeZone, sessions: Sessions): ProposalItem {
  const sessionId = reviewSessionId(p);
  // Only a live session's folder is known here.
  const folder = sessions.find((s) => s.id === sessionId)?.folder ?? null;
  const who = proposalWho(p);
  return {
    kind: 'proposal',
    key: `proposal:${p.id}`,
    proposal: p,
    status: p.status,
    agent: who.agent,
    rest: who.rest,
    pair: proposalPairText(p),
    sessionId,
    at: p.createdAt,
    meta: [p.backers[0]?.clientName, folder, ago(p.createdAt, now, timeZone)].filter((x): x is string => !!x).join(' · '),
  };
}

/** One open Proposal as a Needs you item, or null for one that is not open. */
export function proposalItem(p: AgentProposal, now: number, timeZone: TimeZone, sessions: Sessions): ProposalItem | null {
  return isOpen(p) ? toItem(p, now, timeZone, sessions) : null;
}

function withStatus(proposals: readonly AgentProposal[], status: OpenProposal['status'], now: number, timeZone: TimeZone, sessions: Sessions): ProposalItem[] {
  return proposals.filter((p): p is OpenProposal => p.status === status).map((p) => toItem(p, now, timeZone, sessions));
}

type OpenNoteProposal = AgentNoteProposal & { status: 'pending' | 'later' };

function toNoteItem(p: OpenNoteProposal, now: number, timeZone: TimeZone, sessions: Sessions): NoteProposalItem {
  const folder = sessions.find((s) => s.id === p.sessionId)?.folder ?? null;
  return {
    kind: 'note-proposal',
    key: `note-proposal:${p.id}`,
    proposal: p,
    status: p.status,
    agent: p.tokenName || 'An Agent',
    target: noteProposalTarget(p.dbName, p.collection),
    count: noteProposalCount(p),
    at: p.createdAt,
    meta: [p.clientName, folder, ago(p.createdAt, now, timeZone)].filter((x): x is string => !!x).join(' · '),
  };
}

function noteItems(proposals: readonly AgentNoteProposal[], status: OpenNoteProposal['status'], now: number, timeZone: TimeZone, sessions: Sessions): NoteProposalItem[] {
  return proposals.filter((p): p is OpenNoteProposal => p.status === status).map((p) => toNoteItem(p, now, timeZone, sessions));
}

function unreviewedItems(notes: readonly Note[], unreadable: ReadonlyMap<string, number>, now: number, timeZone: TimeZone): UnreviewedNotesItem[] {
  return unreviewedGroups(notes, unreadable).map((g) => ({ kind: 'unreviewed-notes' as const, key: `unreviewed:${g.tokenId}`, ...g, meta: ago(g.at, now, timeZone) }));
}

function newestFirst<T extends { at: string; key: string }>(items: T[]): T[] {
  return items.sort((a, b) => compareCodeUnits(b.at, a.at) || compareCodeUnits(a.key, b.key));
}

/** Every open request, `pending` Proposal and Note Proposal, Query request, and each Agent's Unreviewed Notes, newest first. */
export function needsYouItems(
  state: Requests,
  now: number,
  timeZone: TimeZone,
  proposals: readonly AgentProposal[],
  sessions: Sessions,
  more: MoreNeedsYou = {},
): NeedsYouItem[] {
  return newestFirst<NeedsYouItem>([
    ...requestItems(state, now, timeZone),
    ...withStatus(proposals, 'pending', now, timeZone, sessions),
    ...noteItems(more.noteProposals ?? [], 'pending', now, timeZone, sessions),
    ...unreviewedItems(more.unreviewedNotes ?? [], more.unreadableUnreviewed ?? new Map(), now, timeZone),
    ...queryItems(state, now, timeZone),
  ]);
}


/**
 * The list's entries (X30 §19.7): the requests of one Connection become one
 * group, newest first inside it, and groups and Proposals sit newest first
 * together. Run after `forSession` where a page lists one session: grouping
 * first would pull other sessions' requests in.
 */
export function groupNeedsYou(items: readonly NeedsYouItem[]): NeedsYouListItem[] {
  const groups = new Map<string, ConnectionRequestGroup>();
  const out: NeedsYouListItem[] = [];
  for (const item of newestFirst([...items])) {
    // Only Connection requests group; every other kind is an item of its own.
    if (item.kind !== 'connection-request') {
      out.push(item);
      continue;
    }
    const group = groups.get(item.connectionId);
    if (group) {
      group.requests.push(item);
      continue;
    }
    // The first request met is the newest, so it names the group.
    const created: ConnectionRequestGroup = {
      kind: 'connection-group',
      key: `connection:${item.connectionId}`,
      connectionId: item.connectionId,
      connectionName: item.connectionName,
      requests: [item],
      newestAt: item.at,
    };
    groups.set(item.connectionId, created);
    out.push(created);
  }
  // A group's newest request came first, so `out` is already newest first.
  return out;
}

/** The `later` Proposals and Note Proposals, under Not now, newest first. */
export function laterItems(
  proposals: readonly AgentProposal[],
  now: number,
  timeZone: TimeZone,
  sessions: Sessions,
  noteProposals: readonly AgentNoteProposal[] = [],
): LaterItem[] {
  return newestFirst<LaterItem>([...withStatus(proposals, 'later', now, timeZone, sessions), ...noteItems(noteProposals, 'later', now, timeZone, sessions)]);
}

/**
 * The items of one session: its Connection requests and Query requests, the
 * Proposals any of its backers filed in it, and the Note Proposals it filed.
 * An Agent's Unreviewed Notes belong to no session.
 */
export function forSession<T extends NeedsYouItem>(items: readonly T[], sessionId: string): T[] {
  // Each kind named, so a kind added later fails the typecheck here rather than landing on the wrong session.
  return items.filter((item): boolean => {
    switch (item.kind) {
      case 'connection-request':
      case 'query-request':
        return item.sessionId === sessionId;
      case 'proposal':
        return item.proposal.backers.some((b) => b.sessionId === sessionId);
      case 'note-proposal':
        return item.proposal.sessionId === sessionId;
      case 'unreviewed-notes':
        return false;
    }
  });
}

/**
 * What Needs you holds per session, for the sidebar's session badge: its open
 * requests, its Query requests and the `pending` Proposals it backs, as a
 * session page lists them.
 */
export function needsYouBySession(
  state: Requests,
  proposals: readonly AgentProposal[],
  noteProposals: readonly AgentNoteProposal[] = [],
): Map<string, number> {
  const out = new Map<string, number>();
  const add = (sessionId: string) => out.set(sessionId, (out.get(sessionId) ?? 0) + 1);
  for (const r of state?.connectionRequests ?? []) add(r.sessionId);
  for (const q of state?.queryRequests ?? []) add(q.sessionId);
  for (const p of proposals) {
    if (p.status !== 'pending') continue;
    // Backers are one per Agent, so a session backs a Proposal once.
    for (const b of p.backers) if (b.sessionId) add(b.sessionId);
  }
  for (const p of noteProposals) if (p.status === 'pending' && p.sessionId) add(p.sessionId);
  return out;
}

/** What a session's Not now is named for: the Agent, where it ran, and its short id, so two like sessions differ. */
export function requestLabel(request: ConnectionRequestItem): string {
  return [request.agent, request.meta, shortId(request.sessionId)].filter((part) => part !== '').join(' · ');
}
