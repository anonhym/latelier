// X30 §10.1: a toast per new Needs you item in Databases mode, updated in
// place, folded from the fourth request or Proposal, none in Agents mode.
import { describe, expect, it } from 'vitest';
import type { AgentConnectionRequest, AgentQueryRequest } from '@shared/types';
import {
  FOLD_AT,
  INITIAL_TOASTS,
  foldTitle,
  noteProposalFoldTitle,
  hideNoteProposalToasts,
  hideProposalToasts,
  hideQueryToasts,
  hideRequestToasts,
  hideToast,
  proposalFoldTitle,
  queryFoldTitle,
  stepToasts,
  toastCards,
  type ToastState,
} from '../../src/features/agents/agentToasts';
import { needsYouItems, type NeedsYouItem } from '../../src/features/agents/needsYou';
import { proposal } from '../helpers/agentProposalFixture';
import { noteProposal, unreviewedNote } from '../helpers/noteProposalFixture';

const NOW = Date.parse('2026-11-27T12:00:00.000Z');
const at = (m: number) => new Date(NOW - m * 60_000).toISOString();

const request = (sessionId: string, over: Partial<AgentConnectionRequest> = {}): AgentConnectionRequest => ({
  sessionId,
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: null,
  connectionId: 'c-shop',
  connectionName: 'Shop (prod)',
  firstAt: at(5),
  lastAt: at(5),
  count: 1,
  lastTool: 'find',
  database: 'shop',
  collection: 'orders',
  lastOutcome: 'refused',
  ...over,
});

const queryRequest = (id: string, over: Partial<AgentQueryRequest> = {}): AgentQueryRequest => ({
  id,
  sessionId: 's1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: null,
  connectionId: 'c-shop',
  connectionName: 'Shop (prod)',
  database: 'shop',
  collection: 'orders',
  kind: 'find',
  reason: null,
  createdAt: at(5),
  ...over,
});

const items = (requests: AgentConnectionRequest[], proposals = [] as ReturnType<typeof proposal>[], queries: AgentQueryRequest[] = []): NeedsYouItem[] =>
  needsYouItems({ connectionRequests: requests, queryRequests: queries }, NOW, undefined, proposals, []);

const step = (prev: ToastState, list: NeedsYouItem[], over: { needsYouVisible?: boolean; proposalsLoaded?: boolean } = {}) =>
  stepToasts(prev, { items: list, needsYouVisible: over.needsYouVisible ?? false, proposalsLoaded: over.proposalsLoaded ?? true });

const keysOf = (state: ToastState, list: NeedsYouItem[], needsYouVisible = false) => toastCards(state, list, needsYouVisible).map((c) => c.key);

describe('stepToasts', () => {
  it('starts with no toast up, nothing seen, and no Proposal baseline', () => {
    expect(INITIAL_TOASTS.open).toEqual([]);
    expect(INITIAL_TOASTS.seen.size).toBe(0);
    expect(INITIAL_TOASTS.proposalsBaselined).toBe(false);
  });

  it('toasts each new request once, newest on top', () => {
    const one = items([request('s1')]);
    let s = step(INITIAL_TOASTS, one);
    expect(s.open).toEqual(['s1\u0000c-shop']);
    const two = items([request('s1'), request('s2', { lastAt: at(1) })]);
    s = step(s, two);
    expect(keysOf(s, two)).toEqual(['s2\u0000c-shop', 's1\u0000c-shop']);
    // The same items again change nothing, down to the state's identity.
    expect(step(s, two)).toBe(s);
  });

  it('updates a request in place on a later refusal of the same pair, never adding one', () => {
    let s = step(INITIAL_TOASTS, items([request('s1'), request('s2', { lastAt: at(4) })]));
    const refusedAgain = items([request('s1', { lastAt: at(0), count: 2, lastTool: 'count' }), request('s2', { lastAt: at(4) })]);
    s = step(s, refusedAgain);
    const cards = toastCards(s, refusedAgain, false);
    expect(cards.map((c) => c.key)).toEqual(['s2\u0000c-shop', 's1\u0000c-shop']);
    expect(cards[1]?.kind === 'request' && cards[1].item.meta).toContain('count on shop.orders');
  });

  it('forgets an item that left Needs you, so a fresh request for the pair toasts again', () => {
    const one = items([request('s1')]);
    let s = step(INITIAL_TOASTS, one);
    s = step(s, []);
    // Its toast goes with it, without a dismiss.
    expect(s.open).toEqual([]);
    expect(s.seen.size).toBe(0);
    s = step(s, one);
    expect(keysOf(s, one)).toEqual(['s1\u0000c-shop']);
  });

  it('keeps a dismissed toast hidden while its request stays open and updates', () => {
    let s = step(INITIAL_TOASTS, items([request('s1')]));
    s = hideToast(s, 's1\u0000c-shop');
    const updated = items([request('s1', { lastAt: at(0), count: 3 })]);
    s = step(s, updated);
    expect(keysOf(s, updated)).toEqual([]);
    // The badge still counts it: the item is still in Needs you.
    expect(updated).toHaveLength(1);
  });

  it('shows nothing while the Needs you list is on screen, and an item that arrived then never toasts afterwards', () => {
    const one = items([request('s1')]);
    let s = step(INITIAL_TOASTS, one, { needsYouVisible: true });
    expect(keysOf(s, one, true)).toEqual([]);
    expect(s.seen.has('s1\u0000c-shop')).toBe(true);
    s = step(s, one, { needsYouVisible: false });
    expect(keysOf(s, one)).toEqual([]);
  });

  it('hides open toasts while the Needs you list is on screen and shows them again after', () => {
    const one = items([request('s1')]);
    const s = step(INITIAL_TOASTS, one);
    expect(toastCards(s, one, true)).toEqual([]);
    expect(keysOf(s, one, false)).toEqual(['s1\u0000c-shop']);
  });

  it('keeps an item forgotten while the list is on screen when it leaves there too', () => {
    const one = items([request('s1')]);
    let s = step(INITIAL_TOASTS, one, { needsYouVisible: true });
    // One leaves and another arrives in the same step: the state still changes.
    const other = items([request('s2')]);
    s = step(s, other, { needsYouVisible: true });
    expect([...s.seen]).toEqual(['s2\u0000c-shop']);
  });

  it('toasts a new pending Proposal, but not the ones already open when the first list lands', () => {
    const old = proposal({ id: 'old', createdAt: at(30) });
    let s = step(INITIAL_TOASTS, items([], []), { proposalsLoaded: false });
    expect(s.proposalsBaselined).toBe(false);
    // Before the first list, a Proposal is neither toasted nor seen.
    const early = items([], [old]);
    s = step(s, early, { proposalsLoaded: false });
    expect(s.seen.has('proposal:old')).toBe(false);
    s = step(s, early, { proposalsLoaded: true });
    expect(s.proposalsBaselined).toBe(true);
    expect(keysOf(s, early)).toEqual([]);
    const fresh = items([], [old, proposal({ id: 'new', createdAt: at(0) })]);
    s = step(s, fresh);
    expect(keysOf(s, fresh)).toEqual(['proposal:new']);
  });

  it('toasts requests before the first Proposal list lands', () => {
    const one = items([request('s1')]);
    const s = step(INITIAL_TOASTS, one, { proposalsLoaded: false });
    expect(keysOf(s, one)).toEqual(['s1\u0000c-shop']);
    expect(s.proposalsBaselined).toBe(false);
  });

  it('marks the baseline once and reports the change', () => {
    const s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    expect(s).not.toBe(INITIAL_TOASTS);
    expect(s.proposalsBaselined).toBe(true);
    expect(step(s, [], { proposalsLoaded: true })).toBe(s);
  });
});

describe('hideToast', () => {
  it('hides one toast and leaves the rest', () => {
    const two = items([request('s1'), request('s2', { lastAt: at(1) })]);
    const s = step(INITIAL_TOASTS, two);
    const hidden = hideToast(s, 's2\u0000c-shop');
    expect(keysOf(hidden, two)).toEqual(['s1\u0000c-shop']);
    expect(hidden.seen.has('s2\u0000c-shop')).toBe(true);
    expect(hideToast(hidden, 'nope')).toBe(hidden);
  });
});

describe('toastCards', () => {
  const four = items(['s1', 's2', 's3', 's4'].map((id, i) => request(id, { lastAt: at(10 - i) })));

  it('folds the request toasts into one from the fourth', () => {
    expect(FOLD_AT).toBe(4);
    const three = four.slice(1);
    let s = step(INITIAL_TOASTS, three);
    expect(toastCards(s, three, false).map((c) => c.kind)).toEqual(['request', 'request', 'request']);
    s = step(s, four);
    expect(toastCards(s, four, false)).toEqual([{ kind: 'fold', key: 'fold', count: 4 }]);
    expect(foldTitle(4)).toBe('4 Agent requests');
  });

  it('keeps Proposal toasts apart from the fold, in their place', () => {
    let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    const p = proposal({ id: 'p', createdAt: at(20) });
    const first = items([], [p]);
    s = step(s, first);
    const all = items(['s1', 's2', 's3', 's4'].map((id) => request(id)), [p]);
    s = step(s, all);
    expect(toastCards(s, all, false).map((c) => c.kind)).toEqual(['fold', 'proposal']);
  });

  it('folds nothing while three requests share the stack with a Proposal', () => {
    let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    const all = items(['s1', 's2', 's3'].map((id) => request(id)), [proposal({ id: 'p', createdAt: at(20) })]);
    s = step(s, all);
    expect(toastCards(s, all, false).map((c) => c.kind)).toEqual(['request', 'request', 'request', 'proposal']);
  });

  it('puts the fold where the newest request stood, under a newer Proposal', () => {
    let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    const requests = ['s1', 's2', 's3', 's4'].map((id) => request(id));
    s = step(s, items(requests));
    const all = items(requests, [proposal({ id: 'p', createdAt: at(0) })]);
    s = step(s, all);
    expect(toastCards(s, all, false)).toEqual([expect.objectContaining({ kind: 'proposal' }), { kind: 'fold', key: 'fold', count: 4 }]);
  });

  describe('Proposal toasts', () => {
    const proposals = (n: number, agent: (i: number) => string = () => 'laptop-claude') =>
      Array.from({ length: n }, (_, i) =>
        proposal({ id: `p${i}`, createdAt: at(30 - i), backers: [{ ...proposal().backers[0]!, tokenName: agent(i) }] }),
      );
    const opened = (list: ReturnType<typeof proposal>[], requests: AgentConnectionRequest[] = []) => {
      const empty = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
      const all = items(requests, list);
      return { state: step(empty, all), all };
    };

    it('folds from the fourth into one card counting them, from one Agent', () => {
      const three = opened(proposals(3));
      expect(toastCards(three.state, three.all, false).map((c) => c.kind)).toEqual(['proposal', 'proposal', 'proposal']);
      const four = opened(proposals(4));
      expect(toastCards(four.state, four.all, false)).toEqual([{ kind: 'proposal-fold', key: 'proposal-fold', count: 4, agent: 'laptop-claude' }]);
    });

    it('names no Agent when the burst spans several', () => {
      const { state, all } = opened(proposals(4, (i) => (i === 0 ? 'ci-bot' : 'laptop-claude')));
      expect(toastCards(state, all, false)).toEqual([{ kind: 'proposal-fold', key: 'proposal-fold', count: 4, agent: null }]);
    });

    it('titles the fold by Agent, or by count alone when mixed', () => {
      expect(proposalFoldTitle(4, 'laptop-claude')).toBe('4 Proposals from laptop-claude');
      expect(proposalFoldTitle(5, null)).toBe('5 Agent Proposals');
    });

    it('folds apart from requests: three requests and four Proposals fold only the Proposals', () => {
      const { state, all } = opened(proposals(4), ['s1', 's2', 's3'].map((id) => request(id)));
      expect(toastCards(state, all, false).map((c) => c.kind).sort((a, b) => a.localeCompare(b))).toEqual(['proposal-fold', 'request', 'request', 'request']);
    });

    it('folds each kind at its own threshold when both are over it', () => {
      const { state, all } = opened(proposals(4), ['s1', 's2', 's3', 's4'].map((id) => request(id)));
      const kinds = toastCards(state, all, false).map((c) => c.kind);
      expect(kinds.sort((a, b) => a.localeCompare(b))).toEqual(['fold', 'proposal-fold']);
    });

    it('puts the fold where the newest Proposal toast stood', () => {
      let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
      const requests = [request('s1')];
      const first = items(requests, proposals(4));
      s = step(s, first);
      // The Proposals are older than both requests, so the fold sits below them.
      const later = items([request('s1'), request('s2', { lastAt: at(0) })], proposals(4));
      s = step(s, later);
      expect(toastCards(s, later, false).map((c) => c.kind)).toEqual(['request', 'request', 'proposal-fold']);
    });

    it('hides only the Proposal toasts when the fold is opened or dismissed', () => {
      const { state, all } = opened(proposals(4), [request('s1')]);
      const hidden = hideProposalToasts(state, all);
      expect(hidden.open).toEqual(['s1\u0000c-shop']);
      expect(hideProposalToasts(hidden, all)).toBe(hidden);
      expect(hideRequestToasts(state, all).open.every((k) => k.startsWith('proposal:'))).toBe(true);
    });
  });

  describe('Query request toasts (X30 §20.3)', () => {
    const queries = (n: number, agent: (i: number) => string = () => 'laptop-claude') =>
      Array.from({ length: n }, (_, i) => queryRequest(`q${i}`, { createdAt: at(30 - i), tokenName: agent(i) }));
    const opened = (list: AgentQueryRequest[], requests: AgentConnectionRequest[] = []) => {
      const empty = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
      const all = items(requests, [], list);
      return { state: step(empty, all), all };
    };

    it('toasts each one as a card of its own, drawn from its item', () => {
      const { state, all } = opened(queries(1));
      const [card] = toastCards(state, all, false);
      expect(card).toMatchObject({ kind: 'query', key: 'query:q0' });
      expect(card?.kind === 'query' && card.item.namespace).toBe('shop.orders');
    });

    it('folds from the fourth into one card, from one Agent or from several', () => {
      const three = opened(queries(3));
      expect(toastCards(three.state, three.all, false).map((c) => c.kind)).toEqual(['query', 'query', 'query']);
      const four = opened(queries(4));
      expect(toastCards(four.state, four.all, false)).toEqual([{ kind: 'query-fold', key: 'query-fold', count: 4, agent: 'laptop-claude' }]);
      const mixed = opened(queries(4, (i) => (i === 0 ? 'ci-bot' : 'laptop-claude')));
      expect(toastCards(mixed.state, mixed.all, false)).toEqual([{ kind: 'query-fold', key: 'query-fold', count: 4, agent: null }]);
    });

    it('titles the fold by Agent, or by count alone when mixed', () => {
      expect(queryFoldTitle(4, 'laptop-claude')).toBe('4 queries from laptop-claude');
      expect(queryFoldTitle(5, null)).toBe('5 Agent queries');
    });

    it('folds apart from requests: three requests and four queries fold only the queries', () => {
      const { state, all } = opened(queries(4), ['s1', 's2', 's3'].map((id) => request(id)));
      expect(toastCards(state, all, false).map((c) => c.kind).sort((a, b) => a.localeCompare(b))).toEqual(['query-fold', 'request', 'request', 'request']);
    });

    it('hides only the query toasts when the fold is opened or dismissed', () => {
      const { state, all } = opened(queries(4), [request('s1')]);
      const hidden = hideQueryToasts(state, all);
      expect(hidden.open).toEqual(['s1\u0000c-shop']);
      expect(hideQueryToasts(hidden, all)).toBe(hidden);
      expect(hideRequestToasts(state, all).open.every((k) => k.startsWith('query:'))).toBe(true);
      expect(hideProposalToasts(state, all)).toBe(state);
    });
  });

  it('skips a toast whose item is gone', () => {
    const one = items([request('s1')]);
    const s = step(INITIAL_TOASTS, one);
    expect(toastCards(s, [], false)).toEqual([]);
  });

  it('draws a Proposal toast from its item', () => {
    let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    const list = items([], [proposal({ id: 'p' })]);
    s = step(s, list);
    const [card] = toastCards(s, list, false);
    expect(card?.kind).toBe('proposal');
    expect(card?.kind === 'proposal' && card.item.pair).toBe('orders.customerId → customers._id');
  });
});

describe('hideRequestToasts', () => {
  it('hides every request toast and keeps the Proposal ones', () => {
    let s = step(INITIAL_TOASTS, [], { proposalsLoaded: true });
    const p = proposal({ id: 'p', createdAt: at(20) });
    const all = items([request('s1'), request('s2')], [p]);
    s = step(s, all);
    const hidden = hideRequestToasts(s, all);
    expect(keysOf(hidden, all)).toEqual(['proposal:p']);
    expect(hideRequestToasts(hidden, all)).toBe(hidden);
  });
});

describe('Note Proposal toasts', () => {
  const notes = (...ids: string[]) =>
    needsYouItems(null, NOW, undefined, [], [], { noteProposals: ids.map((id, i) => noteProposal({ id, createdAt: at(i + 1) })) });
  const stepNotes = (prev: ToastState, list: NeedsYouItem[], over: { notesLoaded?: boolean; needsYouVisible?: boolean } = {}) =>
    stepToasts(prev, { items: list, needsYouVisible: over.needsYouVisible ?? false, proposalsLoaded: true, noteProposalsLoaded: over.notesLoaded });

  it('baselines the ones open at launch, and toasts a new one after', () => {
    let s = stepNotes(INITIAL_TOASTS, notes('old'));
    expect(s.open).toEqual([]);
    expect(s.noteProposalsBaselined).toBe(true);
    s = stepNotes(s, notes('new', 'old'));
    expect(s.open).toEqual(['note-proposal:new']);
    expect(toastCards(s, notes('new', 'old'), false).map((c) => c.kind)).toEqual(['note-proposal']);
  });

  it('waits for the Note Proposals list, whatever the Proposals list did', () => {
    // The Proposals landed; the Note Proposals did not: the one in the list is not yet a new one.
    let s = stepNotes(INITIAL_TOASTS, notes('old'), { notesLoaded: false });
    expect(s.open).toEqual([]);
    expect(s.noteProposalsBaselined).toBe(false);
    s = stepNotes(s, notes('old'), { notesLoaded: true });
    expect(s.open).toEqual([]);
    expect(s.noteProposalsBaselined).toBe(true);
  });

  it('does not wait when no Note Proposal list is kept', () => {
    const s = stepToasts(INITIAL_TOASTS, { items: [], needsYouVisible: false, proposalsLoaded: true });
    expect(s.noteProposalsBaselined).toBe(true);
  });

  it('is seen, never toasted, while Needs you is on screen', () => {
    const base = stepNotes(INITIAL_TOASTS, []);
    const s = stepNotes(base, notes('n1'), { needsYouVisible: true });
    expect(s.open).toEqual([]);
    expect(s.seen.has('note-proposal:n1')).toBe(true);
  });

  it('never toasts an Unreviewed group, nor keeps it as seen', () => {
    const base = stepNotes(INITIAL_TOASTS, []);
    const list = needsYouItems(null, NOW, undefined, [], [], { unreviewedNotes: [unreviewedNote()] });
    const s = stepNotes(base, list);
    expect(s.open).toEqual([]);
    expect(s.seen.size).toBe(0);
    expect(toastCards({ ...s, open: ['unreviewed:t1'] }, list, false)).toEqual([]);
  });

  it('shows one Note Proposal as its own toast, and folds two or more from one Agent into one card', () => {
    const one = notes('n1');
    expect(toastCards(stepNotes(stepNotes(INITIAL_TOASTS, []), one), one, false).map((c) => c.kind)).toEqual(['note-proposal']);
    const two = notes('n2', 'n1');
    const cards = toastCards(stepNotes(stepNotes(INITIAL_TOASTS, []), two), two, false);
    expect(cards).toEqual([{ kind: 'note-proposal-fold', key: 'note-proposal-fold:t1', count: 2, agent: 'laptop-claude', tokenId: 't1' }]);
  });

  it('folds each Agent apart, so a lone Agent keeps its own toast beside another\'s fold', () => {
    const list = needsYouItems(null, NOW, undefined, [], [], {
      noteProposals: [
        noteProposal({ id: 'a', tokenId: 'tA', tokenName: 'alpha', createdAt: at(1) }),
        noteProposal({ id: 'b', tokenId: 'tB', tokenName: 'beta', createdAt: at(2) }),
        noteProposal({ id: 'c', tokenId: 'tA', tokenName: 'alpha', createdAt: at(3) }),
      ],
    });
    const s = stepNotes(stepNotes(INITIAL_TOASTS, []), list);
    expect(toastCards(s, list, false).map((c) => (c.kind === 'note-proposal-fold' ? `fold:${c.tokenId}:${c.count}` : c.kind))).toEqual(['fold:tA:2', 'note-proposal']);
  });

  it('leaves requests and Proposals alone beside a Note Proposal fold', () => {
    const list = [...items([request('s1')]), ...notes('n2', 'n1')];
    const s = stepNotes(stepNotes(INITIAL_TOASTS, []), list);
    expect(toastCards(s, list, false).map((c) => c.kind).sort((x, y) => x.localeCompare(y))).toEqual(['note-proposal-fold', 'request']);
  });

  it('titles the fold, and hides only that Agent\'s Note Proposal toasts', () => {
    expect(noteProposalFoldTitle(4, 'laptop-claude')).toBe('4 Note Proposals from laptop-claude');
    const list = [
      ...items([request('s1')]),
      ...needsYouItems(null, NOW, undefined, [], [], {
        noteProposals: [
          noteProposal({ id: 'a', tokenId: 'tA', createdAt: at(1) }),
          noteProposal({ id: 'b', tokenId: 'tB', createdAt: at(2) }),
        ],
      }),
    ];
    let s = stepNotes(INITIAL_TOASTS, []);
    s = stepNotes(s, list);
    expect(s.open).toHaveLength(3);
    expect(hideNoteProposalToasts(s, list, 'tA').open).toEqual(['s1\u0000c-shop', 'note-proposal:b']);
    const none = stepNotes(INITIAL_TOASTS, []);
    expect(hideNoteProposalToasts(none, list, 'tA')).toBe(none);
  });
});

describe('Query request and Note Proposal toasts together', () => {
  const both = () => [
    ...items(
      [],
      [],
      ['q1', 'q2', 'q3', 'q4'].map((id, i) => queryRequest(id, { createdAt: at(i + 1) })),
    ),
    ...needsYouItems(null, NOW, undefined, [], [], { noteProposals: [noteProposal({ id: 'n1', createdAt: at(6) }), noteProposal({ id: 'n2', createdAt: at(7) })] }),
  ];
  const stepBoth = (prev: ToastState, list: NeedsYouItem[]) => stepToasts(prev, { items: list, needsYouVisible: false, proposalsLoaded: true, noteProposalsLoaded: true });

  it('folds each kind by its own rule, side by side', () => {
    const list = both();
    const s = stepBoth(stepBoth(INITIAL_TOASTS, []), list);
    expect(toastCards(s, list, false)).toEqual([
      { kind: 'query-fold', key: 'query-fold', count: 4, agent: 'laptop-claude' },
      { kind: 'note-proposal-fold', key: 'note-proposal-fold:t1', count: 2, agent: 'laptop-claude', tokenId: 't1' },
    ]);
  });

  it('hides one kind without the other', () => {
    const list = both();
    const s = stepBoth(stepBoth(INITIAL_TOASTS, []), list);
    expect(hideQueryToasts(s, list).open).toEqual(['note-proposal:n1', 'note-proposal:n2']);
    expect(hideNoteProposalToasts(s, list, 't1').open).toEqual(['query:q1', 'query:q2', 'query:q3', 'query:q4']);
  });
});
