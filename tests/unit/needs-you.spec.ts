// X30 §8: one Needs you list for Home, a session page and the toasts —
// Connection requests and pending Proposals merged, Later apart and uncounted.
import { describe, expect, it } from 'vitest';
import type { AgentConnectionRequest, AgentQueryRequest } from '@shared/types';
import { forSession, groupNeedsYou, laterItems, needsYouBySession, needsYouCount, needsYouItems, proposalItem, queryWhat, requestLabel } from '../../src/features/agents/needsYou';
import { backer, proposal } from '../helpers/agentProposalFixture';
import { noteLine, noteProposal, unreviewedNote } from '../helpers/noteProposalFixture';

const NOW = Date.parse('2026-11-27T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const request = (over: Partial<AgentConnectionRequest> = {}): AgentConnectionRequest => ({
  sessionId: 's1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: '~/Projects/shop-api',
  connectionId: 'c-shop',
  connectionName: 'Shop (prod)',
  firstAt: minutesAgo(3),
  lastAt: minutesAgo(2),
  count: 1,
  lastTool: 'find',
  database: 'shop',
  collection: 'orders',
  lastOutcome: 'refused',
  ...over,
});

const queryRequest = (over: Partial<AgentQueryRequest> = {}): AgentQueryRequest => ({
  id: 'q1',
  sessionId: 's1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: '~/Projects/shop-api',
  connectionId: 'c-shop',
  connectionName: 'Shop (prod)',
  database: 'shop',
  collection: 'orders',
  kind: 'find',
  reason: 'Orders still open',
  createdAt: minutesAgo(1),
  ...over,
});

describe('needsYouCount', () => {
  it('counts Connection requests and pending Proposals, never Later or decided ones', () => {
    const proposals = [
      proposal({ id: 'a' }),
      proposal({ id: 'b' }),
      proposal({ id: 'l', status: 'later' }),
      proposal({ id: 'x', status: 'accepted' }),
    ];
    expect(needsYouCount({ connectionRequests: [request()] }, proposals)).toBe(3);
    expect(needsYouCount(null, proposals)).toBe(2);
    expect(needsYouCount(null, [...proposals, proposal({ id: 'd', status: 'declined' })])).toBe(2);
    expect(needsYouCount({ connectionRequests: [request()] }, [])).toBe(1);
    expect(needsYouCount(null, [])).toBe(0);
  });

  it('counts a Connection once, however many sessions asked for it (X30 §19.7)', () => {
    const asked = (sessionId: string, connectionId: string) => request({ sessionId, connectionId });
    const state = { connectionRequests: [asked('s1', 'c-shop'), asked('s2', 'c-shop'), asked('s3', 'c-shop'), asked('s4', 'c-logs')] };
    expect(needsYouCount(state, [])).toBe(2);
    expect(needsYouCount(state, [proposal({ id: 'a' }), proposal({ id: 'l', status: 'later' })])).toBe(3);
  });
});

describe('groupNeedsYou', () => {
  const group = (requests: AgentConnectionRequest[], proposals = [] as ReturnType<typeof proposal>[]) =>
    groupNeedsYou(needsYouItems({ connectionRequests: requests }, NOW, undefined, proposals, []));

  it('makes one group of the sessions asking for a Connection, newest request first inside it', () => {
    const [only, ...rest] = group([
      request({ sessionId: 's-old', lastAt: minutesAgo(9) }),
      request({ sessionId: 's-new', lastAt: minutesAgo(1), connectionName: 'Shop (renamed)' }),
      request({ sessionId: 's-mid', lastAt: minutesAgo(5) }),
    ]);
    expect(rest).toEqual([]);
    expect(only).toMatchObject({
      kind: 'connection-group',
      key: 'connection:c-shop',
      connectionId: 'c-shop',
      // The newest request names the group.
      connectionName: 'Shop (renamed)',
      newestAt: minutesAgo(1),
    });
    if (only?.kind !== 'connection-group') throw new Error('expected a group');
    expect(only.requests.map((r) => r.sessionId)).toEqual(['s-new', 's-mid', 's-old']);
  });

  it('keeps a lone request as a group of one', () => {
    const [only] = group([request()]);
    expect(only?.kind === 'connection-group' && only.requests.length).toBe(1);
  });

  it('orders groups and Proposals together by newest time, a group by its newest request', () => {
    const entries = group(
      [
        request({ sessionId: 'a1', connectionId: 'c-a', lastAt: minutesAgo(9) }),
        request({ sessionId: 'b1', connectionId: 'c-b', lastAt: minutesAgo(7) }),
        request({ sessionId: 'a2', connectionId: 'c-a', lastAt: minutesAgo(2) }),
      ],
      [proposal({ id: 'mid', createdAt: minutesAgo(5) })],
    );
    // c-a is placed by its request from 2m ago, not its first from 9m ago.
    expect(entries.map((e) => e.key)).toEqual(['connection:c-a', 'proposal:mid', 'connection:c-b']);
  });

  it('breaks a tie in time by the requests\' keys, in code-unit order', () => {
    const at = minutesAgo(3);
    const entries = group([
      request({ sessionId: 's1', connectionId: 'c-b', lastAt: at }),
      request({ sessionId: 's1', connectionId: 'c-B', lastAt: at }),
      request({ sessionId: 's1', connectionId: 'c-a', lastAt: at }),
    ]);
    // Code-unit: 'B' sorts before 'a'; a locale compare would put c-a first.
    expect(entries.map((e) => e.key)).toEqual(['connection:c-B', 'connection:c-a', 'connection:c-b']);
  });

  it('does not change the items it was given', () => {
    const items = needsYouItems({ connectionRequests: [request({ sessionId: 's1' }), request({ sessionId: 's2' })] }, NOW, undefined, [], []);
    const before = items.map((i) => i.key);
    groupNeedsYou(items);
    expect(items.map((i) => i.key)).toEqual(before);
  });

  it('groups only what forSession kept, so a session page never lists another session\'s request', () => {
    const items = needsYouItems({ connectionRequests: [request({ sessionId: 's1' }), request({ sessionId: 's2' })] }, NOW, undefined, [], []);
    const [mine] = groupNeedsYou(forSession(items, 's1'));
    expect(mine?.kind === 'connection-group' && mine.requests.map((r) => r.sessionId)).toEqual(['s1']);
  });
});

describe('needsYouItems', () => {
  it('merges requests and pending Proposals newest first', () => {
    const items = needsYouItems(
      { connectionRequests: [request({ sessionId: 's-old', lastAt: minutesAgo(9) }), request({ sessionId: 's-new', lastAt: minutesAgo(1) })] },
      NOW,
      undefined,
      [proposal({ id: 'mid', createdAt: minutesAgo(5) }), proposal({ id: 'later', status: 'later', createdAt: minutesAgo(0) })],
      [],
    );
    expect(items.map((i) => i.key)).toEqual(['s-new\u0000c-shop', 'proposal:mid', 's-old\u0000c-shop']);
  });

  it('breaks a tie in time by key, so the order never flickers', () => {
    const at = minutesAgo(4);
    const items = needsYouItems(null, NOW, undefined, [proposal({ id: 'b', createdAt: at }), proposal({ id: 'a', createdAt: at })], []);
    expect(items.map((i) => i.key)).toEqual(['proposal:a', 'proposal:b']);
  });

  it('orders a tie by key in code-unit order', () => {
    const at = minutesAgo(4);
    const items = needsYouItems(null, NOW, undefined, [proposal({ id: 'a', createdAt: at }), proposal({ id: 'B', createdAt: at })], []);
    expect(items.map((i) => i.key)).toEqual(['proposal:B', 'proposal:a']);
  });

  it('builds a Proposal item: who, the pair, the session Review opens, and its meta', () => {
    const [item] = needsYouItems(null, NOW, undefined, [proposal({ createdAt: minutesAgo(2), backers: [backer(), backer({ tokenId: 't2', sessionId: 's2' })] })], [
      { id: 's1', folder: '~/Projects/shop-api' },
    ]);
    expect(item).toMatchObject({
      kind: 'proposal',
      key: 'proposal:p1',
      status: 'pending',
      agent: 'laptop-claude',
      rest: ' and 1 other Agent propose',
      pair: 'orders.customerId → customers._id',
      sessionId: 's1',
      at: minutesAgo(2),
      meta: 'claude-code · ~/Projects/shop-api · 2m ago',
    });
  });

  it('leaves out of the meta what was not reported or is not known', () => {
    const item = proposalItem(proposal({ createdAt: minutesAgo(2), backers: [backer({ clientName: null, sessionId: null })] }), NOW, undefined, [
      { id: 's1', folder: '~/x' },
    ]);
    expect(item?.meta).toBe('2m ago');
    // An ended session's folder is not in the live list.
    expect(proposalItem(proposal({ createdAt: minutesAgo(2) }), NOW, undefined, [])?.meta).toBe('claude-code · 2m ago');
    expect(proposalItem(proposal({ createdAt: minutesAgo(2), backers: [] }), NOW, undefined, [])?.meta).toBe('2m ago');
    // Another session's folder is not this one's.
    expect(proposalItem(proposal({ createdAt: minutesAgo(2) }), NOW, undefined, [{ id: 's9', folder: '~/elsewhere' }])?.meta).toBe('claude-code · 2m ago');
  });

  it('makes no item of a decided Proposal', () => {
    for (const status of ['accepted', 'declined', 'expired', 'obsolete'] as const) {
      expect(proposalItem(proposal({ status }), NOW, undefined, [])).toBeNull();
    }
    expect(proposalItem(proposal({ status: 'later' }), NOW, undefined, [])?.status).toBe('later');
    expect(proposalItem(proposal({ status: 'pending' }), NOW, undefined, [])?.status).toBe('pending');
  });
});

describe('laterItems', () => {
  it('lists Later Proposals only, newest first', () => {
    const items = laterItems(
      [
        proposal({ id: 'p', status: 'pending' }),
        proposal({ id: 'l-old', status: 'later', createdAt: minutesAgo(9) }),
        proposal({ id: 'l-new', status: 'later', createdAt: minutesAgo(1) }),
        proposal({ id: 'd', status: 'declined' }),
      ],
      NOW,
      undefined,
      [{ id: 's1', folder: '~/Projects/shop-api' }],
    );
    expect(items[0]?.meta).toContain('~/Projects/shop-api');
    expect(items.map((i) => i.key)).toEqual(['proposal:l-new', 'proposal:l-old']);
  });
});

describe('Query requests (X30 §20)', () => {
  it('counts each one beside the requests and Proposals', () => {
    const state = { connectionRequests: [request()], queryRequests: [queryRequest(), queryRequest({ id: 'q2' })] };
    expect(needsYouCount(state, [proposal({ id: 'p' })])).toBe(4);
    expect(needsYouCount({ connectionRequests: [], queryRequests: [queryRequest()] }, [])).toBe(1);
  });

  it('builds an item: who asks, a find or an aggregation, on which namespace, and its meta', () => {
    const [item] = needsYouItems({ connectionRequests: [], queryRequests: [queryRequest()] }, NOW, undefined, [], []);
    expect(item).toEqual({
      kind: 'query-request',
      key: 'query:q1',
      request: queryRequest(),
      sessionId: 's1',
      agent: 'laptop-claude',
      what: 'a find',
      namespace: 'shop.orders',
      at: minutesAgo(1),
      meta: 'claude-code · ~/Projects/shop-api · 1m ago',
    });
    expect(queryWhat('aggregate')).toBe('an aggregation');
    expect(queryWhat('find')).toBe('a find');
  });

  it('names an Agent whose name is empty "An Agent" too', () => {
    const [item] = needsYouItems({ connectionRequests: [], queryRequests: [queryRequest({ tokenName: '' })] }, NOW, undefined, [], []);
    expect(item).toMatchObject({ agent: 'An Agent' });
  });

  it('names an Agent with no name "An Agent", and leaves unknown parts out of the meta', () => {
    const [item] = needsYouItems({ connectionRequests: [], queryRequests: [queryRequest({ tokenName: null, clientName: null, folder: null })] }, NOW, undefined, [], []);
    expect(item).toMatchObject({ agent: 'An Agent', meta: '1m ago' });
  });

  it('merges with the other items newest first, and never groups', () => {
    const state = { connectionRequests: [request()], queryRequests: [queryRequest({ id: 'old', createdAt: minutesAgo(9) }), queryRequest({ id: 'new', createdAt: minutesAgo(0) })] };
    const items = needsYouItems(state, NOW, undefined, [], []);
    expect(items.map((i) => i.key)).toEqual(['query:new', 's1\u0000c-shop', 'query:old']);
    expect(groupNeedsYou(items).map((i) => i.kind)).toEqual(['query-request', 'connection-group', 'query-request']);
  });

  it("belongs to the session that filed it", () => {
    const state = { connectionRequests: [], queryRequests: [queryRequest({ id: 'a' }), queryRequest({ id: 'b', sessionId: 's2' })] };
    expect(forSession(needsYouItems(state, NOW, undefined, [], []), 's2').map((i) => i.key)).toEqual(['query:b']);
  });
});

describe('forSession', () => {
  it("keeps a session's requests, and Proposals any of its backers filed in it", () => {
    const items = needsYouItems(
      { connectionRequests: [request({ sessionId: 's1' }), request({ sessionId: 's2', connectionId: 'c2' })] },
      NOW,
      undefined,
      [
        proposal({ id: 'mine', backers: [backer({ sessionId: 's9' }), backer({ tokenId: 't2', sessionId: 's1' })] }),
        proposal({ id: 'theirs', backers: [backer({ sessionId: 's2' })] }),
      ],
      [],
    );
    expect(forSession(items, 's1').map((i) => i.key).sort((a, b) => a.localeCompare(b))).toEqual(['proposal:mine', 's1\u0000c-shop']);
  });
});

describe('requestLabel', () => {
  it('names a request by its Agent, where it ran and its short id, so like sessions differ', () => {
    const [a, b] = needsYouItems(
      { connectionRequests: [request({ sessionId: '0123456789abcdef' }), request({ sessionId: 'fedcba9876543210' })] },
      NOW,
      undefined,
      [],
      [],
    );
    const items = [a!, b!].filter((i): i is Extract<typeof a, { kind: 'connection-request' }> => i!.kind === 'connection-request');
    expect(items.map(requestLabel).sort((x, y) => (x < y ? -1 : 1))).toEqual([
      'laptop-claude · claude-code · ~/Projects/shop-api · 2m ago · find on shop.orders · 01234567',
      'laptop-claude · claude-code · ~/Projects/shop-api · 2m ago · find on shop.orders · fedcba98',
    ]);
  });

  it('leaves out an empty meta', () => {
    expect(requestLabel({ agent: 'a', meta: '', sessionId: 'abcdefghij' } as never)).toBe('a · abcdefgh');
  });
});

describe('Note Proposals and Unreviewed Notes in Needs you', () => {
  const more = (noteProposals = [noteProposal()], unreviewedNotes = [unreviewedNote()]) => ({ noteProposals, unreviewedNotes });

  it('counts pending Note Proposals with the rest, never a later or decided one, and never an Unreviewed group', () => {
    const notes = [noteProposal({ id: 'a' }), noteProposal({ id: 'b' }), noteProposal({ id: 'l', status: 'later' }), noteProposal({ id: 'd', status: 'decided' }), noteProposal({ id: 'e', status: 'expired' })];
    expect(needsYouCount(null, [], notes)).toBe(2);
    expect(needsYouCount({ connectionRequests: [request()] }, [proposal()], notes)).toBe(4);
    expect(needsYouCount(null, [], [])).toBe(0);
  });

  it('describes a Note Proposal: who, where, how many lines wait and when', () => {
    const [item] = needsYouItems(null, NOW, undefined, [], [{ id: 's1', folder: '~/shop' }], {
      noteProposals: [
        noteProposal({ createdAt: minutesAgo(2), lines: [noteLine({ field: 'a' }), noteLine({ field: 'b' }), noteLine({ field: 'c', status: 'obsolete' }), noteLine({ field: 'd', status: 'declined' })] }),
      ],
    });
    expect(item).toMatchObject({
      kind: 'note-proposal',
      key: 'note-proposal:np1',
      status: 'pending',
      agent: 'laptop-claude',
      target: 'shop.orders',
      count: 2,
      at: minutesAgo(2),
      meta: 'claude-code · ~/shop · 2m ago',
    });
  });

  it('names a Database proposal by its database, and an Agent without a name "An Agent"', () => {
    const [item] = needsYouItems(null, NOW, undefined, [], [], { noteProposals: [noteProposal({ collection: '', tokenName: null, clientName: null, createdAt: minutesAgo(1) })] });
    expect(item).toMatchObject({ target: 'shop', agent: 'An Agent', meta: '1m ago' });
  });

  it('lists only pending Note Proposals among the items, and the later ones under Not now', () => {
    const notes = [noteProposal({ id: 'p' }), noteProposal({ id: 'l', status: 'later' }), noteProposal({ id: 'd', status: 'decided' })];
    expect(needsYouItems(null, NOW, undefined, [], [], { noteProposals: notes }).map((i) => i.key)).toEqual(['note-proposal:p']);
    expect(laterItems([], NOW, undefined, [], notes).map((i) => [i.kind, i.key])).toEqual([['note-proposal', 'note-proposal:l']]);
  });

  it('merges later Proposals and later Note Proposals newest first', () => {
    const later = laterItems(
      [proposal({ id: 'old', status: 'later', createdAt: minutesAgo(30) })],
      NOW,
      undefined,
      [],
      [noteProposal({ id: 'new', status: 'later', createdAt: minutesAgo(5) })],
    );
    expect(later.map((i) => i.key)).toEqual(['note-proposal:new', 'proposal:old']);
  });

  it('groups the Unreviewed Notes by Agent, newest first, with the newest time', () => {
    const notes = [
      unreviewedNote({ id: '1', authorTokenId: 't1', authorName: 'laptop-claude', updatedAt: minutesAgo(20) }),
      unreviewedNote({ id: '2', authorTokenId: 't1', authorName: 'laptop-claude', updatedAt: minutesAgo(10) }),
      unreviewedNote({ id: '3', authorTokenId: 't2', authorName: null, updatedAt: minutesAgo(15) }),
    ];
    const items = needsYouItems(null, NOW, undefined, [], [], { unreviewedNotes: notes });
    expect(items).toEqual([
      { kind: 'unreviewed-notes', key: 'unreviewed:t1', tokenId: 't1', agent: 'laptop-claude', count: 2, at: minutesAgo(10), meta: '10m ago' },
      { kind: 'unreviewed-notes', key: 'unreviewed:t2', tokenId: 't2', agent: 'An Agent', count: 1, at: minutesAgo(15), meta: '15m ago' },
    ]);
  });

  it('lists an Agent whose Unreviewed Notes are all unreadable, with no time to show', () => {
    const items = needsYouItems(null, NOW, undefined, [], [], { unreviewedNotes: [], unreadableUnreviewed: new Map([['t9', 2]]) });
    expect(items).toEqual([
      { kind: 'unreviewed-notes', key: 'unreviewed:t9', tokenId: 't9', agent: 'An Agent', count: 2, at: '', meta: '' },
    ]);
  });

  it('lists every kind newest first, each as its own entry rather than a Connection group', () => {
    const items = needsYouItems({ connectionRequests: [request({ lastAt: minutesAgo(4) })] }, NOW, undefined, [proposal({ createdAt: minutesAgo(3) })], [], {
      noteProposals: [noteProposal({ createdAt: minutesAgo(2) })],
      unreviewedNotes: [unreviewedNote({ updatedAt: minutesAgo(1) })],
    });
    expect(groupNeedsYou(items).map((i) => i.kind)).toEqual(['unreviewed-notes', 'note-proposal', 'proposal', 'connection-group']);
  });

  it('puts a Note Proposal on the page of the session that filed it, and no Unreviewed group on any', () => {
    const items = needsYouItems(null, NOW, undefined, [], [], more([noteProposal({ sessionId: 's1' }), noteProposal({ id: 'other', sessionId: 's2' }), noteProposal({ id: 'none', sessionId: null })]));
    expect(forSession(items, 's1').map((i) => i.key)).toEqual(['note-proposal:np1']);
    expect(forSession(needsYouItems(null, NOW, undefined, [], [], { unreviewedNotes: [unreviewedNote()] }), 's1')).toEqual([]);
  });

  it('counts a pending Note Proposal against the session that filed it', () => {
    const counts = needsYouBySession(null, [], [noteProposal({ sessionId: 's1' }), noteProposal({ id: 'b', sessionId: 's1' }), noteProposal({ id: 'l', status: 'later', sessionId: 's1' }), noteProposal({ id: 'n', sessionId: null })]);
    expect([...counts]).toEqual([['s1', 2]]);
  });
});
