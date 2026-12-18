import type { ConnectionRequestItem, NeedsYouItem, NoteProposalItem, ProposalItem, QueryRequestItem } from './needsYou';

/**
 * Agent toasts (X30 §10.1), as a pure state step. Each new
 * Needs you item toasts once; a later refusal of the same pair has the same
 * key, so its toast is drawn from the newer item in place and never added
 * again. A toast stays until it is acted on or dismissed, and either only
 * hides it: the item stays in Needs you and keeps its badge.
 */
export interface ToastState {
  /** Keys of items already offered (toasted, or seen while no toast could show). */
  seen: ReadonlySet<string>;
  /** Keys with a toast up, newest first. */
  open: readonly string[];
  /**
   * Set once the first list of Proposals has landed. Proposals outlive a run,
   * so the ones already open at launch are badged, not toasted.
   */
  proposalsBaselined: boolean;
  /** The same for Note Proposals, which are listed apart and so land on their own. */
  noteProposalsBaselined: boolean;
}

export const INITIAL_TOASTS: ToastState = { seen: new Set(), open: [], proposalsBaselined: false, noteProposalsBaselined: false };

/** From the fourth open toast of a kind, that kind's toasts fold into one. */
export const FOLD_AT = 4;

export interface ToastInput {
  /** Every open Connection request, `pending` Proposal and `pending` Note Proposal. An Unreviewed group is never toasted. */
  items: readonly NeedsYouItem[];
  /**
   * True only while the Needs you list is on screen: the Agents tab in front on
   * its Home page. The item shows in the list in place, so it is seen, never
   * toasted. A collection tab in front, or another Agents page, does not count.
   */
  needsYouVisible: boolean;
  /** False until the first list of Proposals has been read. */
  proposalsLoaded: boolean;
  /** False until the first list of Note Proposals has been read; absent means no Note Proposal list is kept. */
  noteProposalsLoaded?: boolean;
}

/**
 * The next toast state for the items now open. An item no longer open is
 * forgotten, so a fresh request for the same pair later toasts again.
 */
export function stepToasts(prev: ToastState, input: ToastInput): ToastState {
  const keys = new Set(input.items.map((i) => i.key));
  const seen = new Set([...prev.seen].filter((k) => keys.has(k)));
  const open = prev.open.filter((k) => keys.has(k));
  const baselining = input.proposalsLoaded && !prev.proposalsBaselined;
  const notesLoaded = input.noteProposalsLoaded ?? true;
  const baseliningNotes = notesLoaded && !prev.noteProposalsBaselined;
  const added: string[] = [];
  for (const item of input.items) {
    if (seen.has(item.key)) continue;
    // Already saved, and not urgent: the list and the Agent page carry it.
    if (item.kind === 'unreviewed-notes') continue;
    // A Proposal waits for its first list: it is the baseline, or a new one.
    if (item.kind === 'proposal' && !input.proposalsLoaded) continue;
    if (item.kind === 'note-proposal' && !notesLoaded) continue;
    seen.add(item.key);
    if (input.needsYouVisible) continue;
    if (item.kind === 'proposal' && baselining) continue;
    if (item.kind === 'note-proposal' && baseliningNotes) continue;
    added.push(item.key);
  }
  // Items arrive newest first; the newest ends on top.
  const nextOpen = [...added, ...open];
  const proposalsBaselined = prev.proposalsBaselined || input.proposalsLoaded;
  const noteProposalsBaselined = prev.noteProposalsBaselined || notesLoaded;
  // The same state back when nothing changed, so a caller holding it in React state does not re-render.
  const unchanged =
    proposalsBaselined === prev.proposalsBaselined &&
    noteProposalsBaselined === prev.noteProposalsBaselined &&
    sameKeys([...seen], [...prev.seen]) &&
    sameKeys(nextOpen, prev.open);
  if (unchanged) return prev;
  return { seen, open: nextOpen, proposalsBaselined, noteProposalsBaselined };
}

function sameKeys(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/** Hides one toast, dismissed with ✕ or acted on. The item stays seen, so it never toasts again while open. */
export function hideToast(prev: ToastState, key: string): ToastState {
  if (!prev.open.includes(key)) return prev;
  return { ...prev, open: prev.open.filter((k) => k !== key) };
}

/** Hides every open toast of one kind at once: what Open on a folded toast acts on. */
function hideKind(prev: ToastState, items: readonly NeedsYouItem[], kind: NeedsYouItem['kind']): ToastState {
  const keys = new Set(items.filter((i) => i.kind === kind).map((i) => i.key));
  const open = prev.open.filter((k) => !keys.has(k));
  return open.length === prev.open.length ? prev : { ...prev, open };
}

/** Hides every request toast at once: what Open Agents on the folded toast acts on. */
export function hideRequestToasts(prev: ToastState, items: readonly NeedsYouItem[]): ToastState {
  return hideKind(prev, items, 'connection-request');
}

/** Hides every Proposal toast at once: what Open on the folded Proposal toast acts on. */
export function hideProposalToasts(prev: ToastState, items: readonly NeedsYouItem[]): ToastState {
  return hideKind(prev, items, 'proposal');
}

/** Hides every Note Proposal toast of one Agent at once: what Open on that Agent's folded Note Proposal toast acts on. */
export function hideNoteProposalToasts(prev: ToastState, items: readonly NeedsYouItem[], tokenId: string): ToastState {
  const keys = new Set(items.filter((i) => i.kind === 'note-proposal' && i.proposal.tokenId === tokenId).map((i) => i.key));
  const open = prev.open.filter((k) => !keys.has(k));
  return open.length === prev.open.length ? prev : { ...prev, open };
}

/** Hides every Query request toast at once: what Open on the folded query toast acts on. */
export function hideQueryToasts(prev: ToastState, items: readonly NeedsYouItem[]): ToastState {
  return hideKind(prev, items, 'query-request');
}

export type ToastCard =
  | { kind: 'request'; key: string; item: ConnectionRequestItem }
  | { kind: 'proposal'; key: string; item: ProposalItem }
  | { kind: 'note-proposal'; key: string; item: NoteProposalItem }
  | { kind: 'query'; key: string; item: QueryRequestItem }
  | { kind: 'fold'; key: 'fold'; count: number }
  /** `agent` is the one Agent every folded Proposal came from, else null. */
  | { kind: 'proposal-fold'; key: 'proposal-fold'; count: number; agent: string | null }
  /** One Agent's Note Proposals; `tokenId` names the Agent, `key` carries it so two Agents' folds never collide. */
  | { kind: 'note-proposal-fold'; key: string; count: number; agent: string; tokenId: string }
  /** `agent` is the one Agent every folded Query request came from, else null. */
  | { kind: 'query-fold'; key: 'query-fold'; count: number; agent: string | null };

type SingleCard = Extract<ToastCard, { kind: 'request' | 'proposal' | 'note-proposal' | 'query' }>;

/**
 * Folds one kind of card into one from the fourth, where the newest of them
 * stood. Each kind folds on its own, so a burst of one never hides the other.
 * A new Needs you kind adds a call here.
 */
function foldKind<K extends SingleCard['kind']>(
  cards: ToastCard[],
  kind: K,
  make: (singles: Array<Extract<SingleCard, { kind: K }>>) => ToastCard,
): ToastCard[] {
  const singles = cards.filter((c): c is Extract<SingleCard, { kind: K }> => c.kind === kind);
  if (singles.length < FOLD_AT) return cards;
  const folded: ToastCard[] = [];
  let placed = false;
  for (const card of cards) {
    if (card.kind !== kind) folded.push(card);
    else if (!placed) {
      folded.push(make(singles));
      placed = true;
    }
  }
  return folded;
}

/**
 * The cards to draw, newest on top, each from the item as it is now. None while
 * the Needs you list is on screen. From the fourth request toast the request toasts are one
 * "{n} Agent requests" card; from the fourth Proposal toast the Proposal toasts are one
 * "{n} Proposals from {Agent}" card, each where the newest of them stood. Two or more Note
 * Proposal toasts from one Agent are one card of their own.
 */
export function toastCards(state: ToastState, items: readonly NeedsYouItem[], needsYouVisible: boolean): ToastCard[] {
  if (needsYouVisible) return [];
  const byKey = new Map(items.map((i) => [i.key, i]));
  const cards: ToastCard[] = [];
  for (const key of state.open) {
    const item = byKey.get(key);
    if (!item) continue;
    const card = cardFor(key, item);
    if (card !== null) cards.push(card);
  }
  const requestsFolded = foldKind(cards, 'request', (singles) => ({ kind: 'fold', key: 'fold', count: singles.length }));
  const proposalsFolded = foldKind(requestsFolded, 'proposal', (singles) => ({
    kind: 'proposal-fold',
    key: 'proposal-fold',
    count: singles.length,
    agent: soleAgent(singles),
  }));
  const queriesFolded = foldKind(proposalsFolded, 'query', (singles) => ({ kind: 'query-fold', key: 'query-fold', count: singles.length, agent: soleAgent(singles) }));
  return foldNoteProposals(queriesFolded);
}

/**
 * Each kind named, so a kind added later fails the typecheck here rather than
 * drawing as another's card. Unreviewed Notes are already saved: they never toast.
 */
function cardFor(key: string, item: NeedsYouItem): SingleCard | null {
  switch (item.kind) {
    case 'connection-request':
      return { kind: 'request', key, item };
    case 'proposal':
      return { kind: 'proposal', key, item };
    case 'note-proposal':
      return { kind: 'note-proposal', key, item };
    case 'query-request':
      return { kind: 'query', key, item };
    case 'unreviewed-notes':
      return null;
  }
}

/**
 * Two or more Note Proposal toasts from one Agent are one card, where the
 * newest of them stood: an Agent that files several in a row is one ask. Other
 * Agents' toasts stay as they are, and an Agent's fold never hides another's.
 */
function foldNoteProposals(cards: ToastCard[]): ToastCard[] {
  const byAgent = new Map<string, Array<Extract<ToastCard, { kind: 'note-proposal' }>>>();
  for (const card of cards) {
    if (card.kind !== 'note-proposal') continue;
    const mine = byAgent.get(card.item.proposal.tokenId) ?? [];
    mine.push(card);
    byAgent.set(card.item.proposal.tokenId, mine);
  }
  const placed = new Set<string>();
  const folded: ToastCard[] = [];
  for (const card of cards) {
    if (card.kind !== 'note-proposal') {
      folded.push(card);
      continue;
    }
    const tokenId = card.item.proposal.tokenId;
    const mine = byAgent.get(tokenId)!;
    if (mine.length < 2) folded.push(card);
    else if (!placed.has(tokenId)) {
      placed.add(tokenId);
      folded.push({ kind: 'note-proposal-fold', key: `note-proposal-fold:${tokenId}`, count: mine.length, agent: card.item.agent, tokenId });
    }
  }
  return folded;
}

/** The one Agent every folded card came from, else null. */
function soleAgent(singles: ReadonlyArray<{ item: { agent: string } }>): string | null {
  const agents = new Set(singles.map((c) => c.item.agent));
  const [only] = [...agents];
  return agents.size === 1 ? only! : null;
}

/** The folded request card's title. */
export function foldTitle(count: number): string {
  return `${count} Agent requests`;
}

/** The folded Proposal card's title: "{n} Proposals from {Agent}", or "{n} Agent Proposals" when they come from several. */
export function proposalFoldTitle(count: number, agent: string | null): string {
  return agent === null ? `${count} Agent Proposals` : `${count} Proposals from ${agent}`;
}

/** The folded Note Proposal card's title: "{n} Note Proposals from {Agent}". */
export function noteProposalFoldTitle(count: number, agent: string): string {
  return `${count} Note Proposals from ${agent}`;
}

/** The folded query card's title (X30 §20.3): "{n} queries from {Agent}", or "{n} Agent queries" when they come from several. */
export function queryFoldTitle(count: number, agent: string | null): string {
  return agent === null ? `${count} Agent queries` : `${count} queries from ${agent}`;
}
