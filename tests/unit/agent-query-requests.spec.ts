import { describe, expect, it } from 'vitest';
import { MAX_OPEN_QUERY_REQUESTS } from '../../electron/agent/agentLimits';
import { AgentToolError } from '../../electron/agent/errorMap';
import { QueryRequests, queryRequestKey, type QueryRequestAuthor, type QueryRequestInput } from '../../electron/agent/queryRequests';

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

const AUTHOR: QueryRequestAuthor = { sessionId: 's1', tokenName: 'claude-code', clientName: 'Claude Code', folder: '~/shop' };
const OTHER: QueryRequestAuthor = { ...AUTHOR, sessionId: 's2', tokenName: 'cursor' };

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

  it('keeps key order, since a sort means its order', () => {
    const a = queryRequestKey(input({ parts: { sort: { a: 1, b: 1 } } }));
    const b = queryRequestKey(input({ parts: { sort: { b: 1, a: 1 } } }));
    expect(a).not.toBe(b);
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
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) file(requests, AUTHOR, { parts: { limit: i + 1 } });
    expect(codeOf(() => requests.plan(AUTHOR, input({ parts: { limit: 99 } })))).toBe('QUERY_LIMIT');
    // Another session has room of its own.
    expect(file(requests, OTHER)).toBe(`id-${MAX_OPEN_QUERY_REQUESTS + 1}`);
  });

  it('answers a query already open before it counts the cap', () => {
    const { requests } = setup();
    const ids = [];
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) ids.push(file(requests, AUTHOR, { parts: { limit: i + 1 } }));
    expect(requests.plan(AUTHOR, input({ parts: { limit: MAX_OPEN_QUERY_REQUESTS } }))).toEqual({ id: ids.at(-1) });
  });

  it('has room again once one is opened', () => {
    const { requests } = setup();
    const ids = [];
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) ids.push(file(requests, AUTHOR, { parts: { limit: i + 1 } }));
    requests.open(ids[0]!);
    expect(requests.plan(AUTHOR, input({ parts: { limit: 99 } })).add).toBeTypeOf('function');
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

  it('lets a session show an opened query again', () => {
    const { requests } = setup();
    requests.open(file(requests, AUTHOR));
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
  });

  it('refuses a declined query in its own session only, whatever the reason', () => {
    const { requests } = setup();
    const id = file(requests, AUTHOR);
    expect(requests.decline(id)).toBe(true);
    expect(requests.list()).toEqual([]);
    expect(codeOf(() => requests.plan(AUTHOR, input({ reason: 'Please' })))).toBe('QUERY_DECLINED');
    // Another query from the same session is not declined.
    expect(requests.plan(AUTHOR, input({ parts: { filter: {} } })).add).toBeTypeOf('function');
    // Nor is the same query from another session.
    expect(requests.plan(OTHER, input()).add).toBeTypeOf('function');
  });

  it('keeps every query a session declined, not only the last', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    requests.decline(file(requests, AUTHOR, { parts: { limit: 1 } }));
    expect(codeOf(() => requests.plan(AUTHOR, input()))).toBe('QUERY_DECLINED');
    expect(codeOf(() => requests.plan(AUTHOR, input({ parts: { limit: 1 } })))).toBe('QUERY_DECLINED');
  });

  it('declines nothing for an id that is not open', () => {
    const { requests } = setup();
    expect(requests.decline('missing')).toBe(false);
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
  });

  it('refuses a declined query before its session is full', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    for (let i = 0; i < MAX_OPEN_QUERY_REQUESTS; i++) file(requests, AUTHOR, { parts: { limit: i + 1 } });
    expect(codeOf(() => requests.plan(AUTHOR, input()))).toBe('QUERY_DECLINED');
  });

  it('drops a session’s requests and its declines when it ends, and no other session’s', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    file(requests, AUTHOR, { parts: { limit: 1 } });
    file(requests, OTHER);
    expect(requests.endSession('s1')).toBe(true);
    expect(requests.list().map((r) => r.sessionId)).toEqual(['s2']);
    expect(requests.endSession('s1')).toBe(false);
    // A new session reusing the id starts clean.
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
  });

  it('forgets declines on session end even when nothing was open', () => {
    const { requests } = setup();
    requests.decline(file(requests, AUTHOR));
    expect(requests.endSession('s1')).toBe(false);
    expect(requests.plan(AUTHOR, input()).add).toBeTypeOf('function');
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
