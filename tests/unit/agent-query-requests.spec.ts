import { describe, expect, it } from 'vitest';
import {
  MAX_OPEN_QUERY_REQUESTS,
  MAX_OPEN_QUERY_REQUESTS_PER_AGENT,
  MAX_QUERY_REQUESTS_PER_HOUR,
  OPENED_QUERY_MEMORY_MS,
} from '../../electron/agent/agentLimits';
import { AgentToolError } from '../../electron/agent/errorMap';
import { AGENT_QUERY_LIMIT_MESSAGE, HOURLY_QUERY_LIMIT_MESSAGE, QueryRequests, queryRequestKey, type QueryRequestAuthor, type QueryRequestInput } from '../../electron/agent/queryRequests';

const T0 = Date.parse('2026-12-18T10:00:00.000Z');

function setup() {
  let clock = T0;
  let n = 0;
  const requests = new QueryRequests(
    () => clock,
    () => `id-${++n}`,
  );
  return { requests, tick: (ms: number) => (clock += ms) };
}

const AUTHOR: QueryRequestAuthor = { sessionId: 's1', tokenId: 't1', tokenName: 'claude-code', clientName: 'Claude Code', folder: '~/shop' };
const OTHER: QueryRequestAuthor = { ...AUTHOR, sessionId: 's2', tokenId: 't2', tokenName: 'cursor' };
/** Another session of `AUTHOR`'s Agent. */
const SIBLING: QueryRequestAuthor = { ...AUTHOR, sessionId: 's3' };

/** The n-th of a run of distinct queries. */
const nth = (n: number) => ({ parts: { filter: { n } } });

function input(over: Partial<QueryRequestInput> = {}): QueryRequestInput {
  return {
    connectionId: 'c1',
    connectionName: 'Shop',
    database: 'shop',
    collection: 'orders',
    kind: 'find',
    parts: { filter: { status: 'open' } },
    reason: 'Open orders',
    ...over,
  };
}

/** Files and holds a request, as the runner does once the row is written. */
function file(requests: QueryRequests, author: QueryRequestAuthor, over: Partial<QueryRequestInput> = {}): string {
  const plan = requests.plan(author, input(over));
  plan.add?.();
  return plan.id;
}

function codeOf(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof AgentToolError) return err.code;
    throw err;
  }
  throw new Error('expected a refusal');
}

describe('queryRequestKey', () => {
  it('is the target, the kind and the parts, never the reason', () => {
    const base = queryRequestKey(input());
    expect(queryRequestKey(input({ reason: 'another reason' }))).toBe(base);
    expect(queryRequestKey(input({ connectionId: 'c2' }))).not.toBe(base);
    expect(queryRequestKey(input({ database: 'other' }))).not.toBe(base);
    expect(queryRequestKey(input({ collection: 'other' }))).not.toBe(base);
    expect(queryRequestKey(input({ kind: 'aggregate' }))).not.toBe(base);
    expect(queryRequestKey(input({ parts: { filter: { status: 'closed' } } }))).not.toBe(base);
  });

  const find = (parts: Record<string, unknown>) => queryRequestKey(input({ parts }));
  const pipeline = (stages: unknown[]) => queryRequestKey(input({ kind: 'aggregate', parts: { pipeline: stages } }));

  it('keeps a sort’s key order, since that is what it means', () => {
    expect(find({ sort: { a: 1, b: 1 } })).not.toBe(find({ sort: { b: 1, a: 1 } }));
  });

  it('ignores the order of a filter’s fields, clauses’ fields and operators, and of a projection', () => {
    expect(find({ filter: { a: 1, b: 2 } })).toBe(find({ filter: { b: 2, a: 1 } }));
    for (const op of ['$and', '$or', '$nor']) {
      expect(find({ filter: { [op]: [{ a: 1, b: 2 }] } })).toBe(find({ filter: { [op]: [{ b: 2, a: 1 }] } }));
    }
    expect(find({ filter: { a: { $gt: 1, $lt: 5 } } })).toBe(find({ filter: { a: { $lt: 5, $gt: 1 } } }));
    expect(find({ filter: { a: { $not: { $gt: 1, $lt: 5 } } } })).toBe(find({ filter: { a: { $not: { $lt: 5, $gt: 1 } } } }));
    expect(find({ filter: { a: { $elemMatch: { x: 1, y: 2 } } } })).toBe(find({ filter: { a: { $elemMatch: { y: 2, x: 1 } } } }));
    expect(find({ projection: { a: 1, b: 1 } })).toBe(find({ projection: { b: 1, a: 1 } }));
  });

  it('keeps what does change the meaning', () => {
    // A literal subdocument is matched exactly, order included.
    expect(find({ filter: { a: { x: 1, y: 2 } } })).not.toBe(find({ filter: { a: { y: 2, x: 1 } } }));
    expect(find({ filter: { a: { $eq: { x: 1, y: 2 } } } })).not.toBe(find({ filter: { a: { $eq: { y: 2, x: 1 } } } }));
    // The order of a list is kept.
    expect(find({ filter: { a: { $in: [1, 2] } } })).not.toBe(find({ filter: { a: { $in: [2, 1] } } }));
    expect(find({ filter: { a: 1 } })).not.toBe(find({ filter: { a: 2 } }));
    expect(find({ projection: { a: 1 } })).not.toBe(find({ projection: { a: 0 } }));
    expect(find({ skip: 1 })).not.toBe(find({ skip: 2 }));
    // An operator given something that is not what it takes is left as it is.
    expect(find({ filter: { $or: 'x' } })).not.toBe(find({ filter: { $or: 'y' } }));
  });

  it('ignores a comment and how a value is spelt', () => {
    expect(find({ filter: { n: 5, $comment: 'again' } })).toBe(find({ filter: { n: 5 } }));
    expect(find({ filter: { $and: [{ n: 5, $comment: 'x' }] } })).toBe(find({ filter: { $and: [{ n: 5 }] } }));
    expect(find({ filter: { n: { $numberInt: '5' } } })).toBe(find({ filter: { n: 5 } }));
    const regex = (body: Record<string, string>) => find({ filter: { a: { $regularExpression: body } } });
    expect(regex({ pattern: 'x', options: 'i' })).toBe(regex({ options: 'i', pattern: 'x' }));
    expect(find({ sort: { a: { $numberInt: '1' } } })).toBe(find({ sort: { a: 1 } }));
    expect(find({ projection: { a: true, b: false } })).toBe(find({ projection: { a: 1, b: 0 } }));
    expect(pipeline([{ $match: { n: { $numberInt: '5' } } }])).toBe(pipeline([{ $match: { n: 5 } }]));
    expect(find({ filter: { n: 5 } })).not.toBe(find({ filter: { n: '5' } }));
  });

  it('keeps the other fields of a subdocument that holds a type’s key', () => {
    const dated = (kept: string) => find({ filter: { v: { $date: '2026-01-01T00:00:00Z', kept } } });
    expect(dated('x')).not.toBe(dated('y'));
  });

  it('reads a limit, and an empty or zero part, as no part at all', () => {
    const bare = find({});
    expect(find({ limit: 20 })).toBe(bare);
    expect(find({ filter: {}, projection: {}, sort: {}, skip: 0 })).toBe(bare);
  });

  it('normalizes a pipeline’s $match stages only', () => {
    expect(pipeline([{ $match: { a: 1, b: 2 } }])).toBe(pipeline([{ $match: { b: 2, a: 1 } }]));
    expect(pipeline([{ $sort: { a: 1, b: 1 } }])).not.toBe(pipeline([{ $sort: { b: 1, a: 1 } }]));
    expect(pipeline([{ $match: {} }, { $limit: 1 }])).not.toBe(pipeline([{ $limit: 1 }, { $match: {} }]));
    expect(pipeline([{ $limit: 1 }])).not.toBe(pipeline([{ $limit: 2 }]));
    expect(queryRequestKey(input({ kind: 'aggregate', parts: {} }))).not.toBe(pipeline([]));
  });

  it('cannot be made equal by moving text between two names', () => {
    expect(queryRequestKey(input({ database: 'a', collection: 'bc' }))).not.toBe(queryRequestKey(input({ database: 'ab', collection: 'c' })));
  });
});

describe('QueryRequests', () => {
  it('holds nothing until add runs, then lists the request with its author and the clock', () => {
    const { requests } = setup();
    const plan = requests.plan(AUTHOR, input());
    expect(plan.id).toBe('id-1');
    expect(requests.list()).toEqual([]);
    plan.add!();
    expect(requests.list()).toEqual([
      {
        id: 'id-1',
        sessionId: 's1',
        tokenName: 'claude-code',
        clientName: 'Claude Code',
        folder: '~/shop',
        connectionId: 'c1',
        connectionName: 'Shop',
        database: 'shop',
        collection: 'orders',
        kind: 'find',
        reason: 'Open orders',
        createdAt: '2026-12-18T10:00:00.000Z',
      },
    ]);
  });

  it('answers the same open query with its id and nothing to add, whatever the reason', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR);
    const again = requests.plan(AUTHOR, input({ reason: 'Said differently' }));
    expect(again).toEqual({ id });
    expect(requests.list()).toHaveLength(1);
  });

  it('files the same query from another session as a request of its own', () => {
    const { requests } = setup();
    const first = file(requests, AUTHOR);
    const second = file(requests, OTHER);
    expect(second).not.toBe(first);
    expect(requests.list().map((r) => r.sessionId)).toEqual(['s1', 's2']);
  });

  it('refuses the sixth open request of a session, and only of that session', () => {
    const { requests } = setup();
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) file(requests, AUTHOR, nth(i));
    expect(codeOf(() => requests.plan(AUTHOR, input(nth(99))))).toBe('QUERY_LIMIT');
    // Another session has room of its own.
    expect(file(requests, OTHER)).toBe(`id-${MAX_OPEN_QUERY_REQUESTS + 1}`);
  });

  it('answers a query already open before it counts the cap', () => {
    const { requests } = setup();
    const ids = [];
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) ids.push(file(requests, AUTHOR, nth(i)));
    expect(requests.plan(AUTHOR, input(nth(MAX_OPEN_QUERY_REQUESTS - 1)))).toEqual({ id: ids.at(-1) });
  });

  it('has room again once one is opened', () => {
    const { requests } = setup();
    const ids = [];
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) ids.push(file(requests, AUTHOR, nth(i)));
    requests.open(ids[0]!);
    expect(requests.plan(AUTHOR, input(nth(99))).add).toBeTypeOf('function');
  });

  it('hands back what the tab is filled with on open, once', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR, { kind: 'aggregate', parts: { pipeline: [{ $match: { a: 1 } }] } });
    expect(requests.open(id)).toEqual({
      kind: 'aggregate',
      connectionId: 'c1',
      database: 'shop',
      collection: 'orders',
      request: '{"pipeline":[{"$match":{"a":1}}]}',
    });
    expect(requests.list()).toEqual([]);
    expect(requests.open(id)).toBeNull();
  });

  it('reads the query without taking the request when asked to keep it', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR);
    expect(requests.open(id, true)).not.toBeNull();
    expect(requests.list().map((r) => r.id)).toEqual([id]);
    expect(requests.open(id, true)).not.toBeNull();
    expect(requests.open(id)).not.toBeNull();
    expect(requests.list()).toEqual([]);
  });

  it('does not file a query the Agent’s user opened, until the memory lapses', () => {
    const { requests, tick } = setup();
    const id = file(requests, AUTHOR);
    requests.open(id);
    tick(OPENED_QUERY_MEMORY_MS - 1);
    expect(requests.plan(AUTHOR, input())).toEqual({ id, opened: true });
    expect(requests.plan(SIBLING, input())).toEqual({ id, opened: true });
    expect(requests.plan(OTHER, input()).add).toBeTypeOf('function');
    tick(1);
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
  });

  it('holds on to no opened query once its memory lapsed, whether planning or opening next', () => {
    const { requests, tick } = setup();
    const held = () => (requests as unknown as { opened: Map<string, unknown> }).opened.size;
    requests.open(file(requests, AUTHOR, nth(1)));
    tick(1);
    requests.open(file(requests, AUTHOR, nth(2)));
    tick(OPENED_QUERY_MEMORY_MS - 1);
    requests.plan(AUTHOR, input(nth(3)));
    expect(held()).toBe(1);
    const next = file(requests, AUTHOR, nth(4));
    tick(1);
    requests.open(next);
    expect(held()).toBe(1);
  });

  it('remembers nothing of a request only read with keep', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR);
    requests.open(id, true);
    expect(requests.plan(SIBLING, input()).add).toBeTypeOf('function');
  });

  it('refuses a declined query in every session of that Agent, and drops its copies', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR);
    file(requests, SIBLING, { parts: { filter: { status: 'open' }, limit: 5 } });
    const theirs = file(requests, OTHER);
    const another = file(requests, SIBLING, nth(1));
    expect(requests.decline(id)).toBe(true);
    expect(requests.list().map((r) => r.id)).toEqual([theirs, another]);
    expect(codeOf(() => requests.plan(AUTHOR, input({ reason: 'Please' })))).toBe('QUERY_DECLINED');
    expect(codeOf(() => requests.plan(SIBLING, input({ parts: { filter: { status: 'open' }, limit: 9 } })))).toBe('QUERY_DECLINED');
    // Another query is not declined, nor is the same one for another Agent.
    expect(requests.plan(AUTHOR, input(nth(2))).add).toBeTypeOf('function');
    expect(requests.plan({ ...OTHER, sessionId: 's9' }, input()).add).toBeTypeOf('function');
  });

  it('keeps every query an Agent declined, past the session’s end', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    requests.decline(file(requests, AUTHOR, nth(1)));
    requests.endSession('s1');
    expect(codeOf(() => requests.plan(SIBLING, input()))).toBe('QUERY_DECLINED');
    expect(codeOf(() => requests.plan(SIBLING, input(nth(1))))).toBe('QUERY_DECLINED');
  });

  it('declines nothing for an id that is not open', () => {
    const { requests } = setup();
    expect(requests.decline('missing')).toBe(false);
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
  });

  it('refuses a declined query before its session is full', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) file(requests, AUTHOR, nth(i));
    expect(codeOf(() => requests.plan(AUTHOR, input()))).toBe('QUERY_DECLINED');
  });

  it('caps what one Agent holds open across its sessions', () => {
    const { requests } = setup();
    const author = (i: number) => ({ ...AUTHOR, sessionId: `many-${i}` });
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS_PER_AGENT; i++) file(requests, author(i), nth(i));
    expect(() => requests.plan(author(99), input(nth(99)))).toThrow(AGENT_QUERY_LIMIT_MESSAGE);
    expect(requests.plan(OTHER, input(nth(99))).add).toBeTypeOf('function');
  });

  it('files at most so many for one Agent in an hour, opened ones included', () => {
    const { requests, tick } = setup();
    for (let i = 0; i < MAX_QUERY_REQUESTS_PER_HOUR; i++) {
      requests.open(file(requests, AUTHOR, nth(i)));
      tick(1000);
    }
    expect(() => requests.plan(AUTHOR, input(nth(99)))).toThrow(HOURLY_QUERY_LIMIT_MESSAGE);
    expect(requests.plan(OTHER, input(nth(99))).add).toBeTypeOf('function');
    // The first one leaves the window an hour after it was filed.
    tick(60 * 60 * 1000 - MAX_QUERY_REQUESTS_PER_HOUR * 1000);
    file(requests, AUTHOR, nth(99));
    expect(() => requests.plan(AUTHOR, input(nth(100)))).toThrow(HOURLY_QUERY_LIMIT_MESSAGE);
  });

  it('counts a plan that was never added against nothing', () => {
    const { requests } = setup();
    for (let i = 0; i < MAX_QUERY_REQUESTS_PER_HOUR + 1; i++) requests.plan(AUTHOR, input(nth(i)));
    expect(requests.plan(AUTHOR, input(nth(99))).add).toBeTypeOf('function');
  });

  it('drops a session’s requests when it ends, and no other session’s', () => {
    const { requests } = setup();
    file(requests, AUTHOR);
    file(requests, OTHER);
    expect(requests.endSession('s1')).toBe(true);
    expect(requests.list().map((r) => r.sessionId)).toEqual(['s2']);
    expect(requests.endSession('s1')).toBe(false);
  });

  it('drops every request on a Connection when it ends, and keeps the others', () => {
    const { requests } = setup();
    file(requests, AUTHOR);
    file(requests, OTHER);
    file(requests, AUTHOR, { connectionId: 'c2' });
    expect(requests.endConnection('c1')).toBe(true);
    expect(requests.list().map((r) => r.connectionId)).toEqual(['c2']);
    expect(requests.endConnection('c1')).toBe(false);
  });

  it('shows a renamed Agent’s new name on its session’s requests only', () => {
    const { requests } = setup();
    file(requests, AUTHOR);
    file(requests, OTHER);
    expect(requests.renameSession('s1', 'renamed')).toBe(true);
    expect(requests.list().map((r) => r.tokenName)).toEqual(['renamed', 'cursor']);
    expect(requests.renameSession('none', 'x')).toBe(false);
  });

  it('lists oldest first, stamped by the clock at filing', () => {
    const { requests, tick } = setup();
    file(requests, AUTHOR);
    tick(60_000);
    file(requests, OTHER);
    expect(requests.list().map((r) => r.createdAt)).toEqual(['2026-12-18T10:00:00.000Z', '2026-12-18T10:01:00.000Z']);
  });

  it('lists copies a caller cannot change what is held through', () => {
    const { requests } = setup();
    file(requests, AUTHOR);
    const [listed] = requests.list();
    listed!.database = 'changed';
    expect(requests.list()[0]!.database).toBe('shop');
  });
});
