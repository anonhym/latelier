import { describe, it, expect } from 'vitest';
import { MongoServerError, MongoServerSelectionError, type TopologyDescription } from 'mongodb';
import { AGENT_TOOLS, type ToolContext } from '../../electron/agent/tools';
import { AgentToolError } from '../../electron/agent/errorMap';
import type { AgentGate, AgentSessionIdentity } from '../../electron/agent/AgentGate';
import { LISTING_LIMIT } from '../../electron/agent/readOps';
import { DEFAULT_RESPONSE_BYTES } from '../../electron/agent/resultBudget';
import { envelopeBody } from '../helpers/agentFixture';

/** No test here files or reads a Proposal: a call that reaches one is a bug in the test. */
const NO_PROPOSALS = {
  propose: (): never => {
    throw new Error('no Proposals in this test');
  },
  statusFor: (): never => {
    throw new Error('no Proposals in this test');
  },
  listForToken: (): never => {
    throw new Error('no Proposals in this test');
  },
};

/** No test here files or reads a Note Proposal: a call that reaches one is a bug in the test. */
/** `show_query` is not under test here: filing a request is a test failure. */
const NO_QUERY_REQUESTS = {
  plan: () => {
    throw new Error('not under test');
  },
};
const NO_NOTE_PROPOSALS = {
  submit: (): never => {
    throw new Error('no Note Proposals in this test');
  },
  statusFor: () => null,
};

const tool = AGENT_TOOLS.find((t) => t.name === 'list_connections')!;
const session: AgentSessionIdentity = { sessionId: 's', tokenId: 't', tokenHash: 'h', tokenName: 'n', clientName: null, clientVersion: null };

interface FakeOptions {
  shared: Array<{ id: string; name: string }>;
  databases: (id: string) => string[];
  /** Runs after the databases of every Connection were read, before the call serialises. */
  afterReads?: () => void;
  tokenOk?: () => boolean;
  /** Ids that are no longer open by the time the call serialises. */
  closedAfterReads?: string[];
  /** What opening a lease on this Connection throws, instead of answering. */
  failWith?: (id: string) => unknown;
  warned?: unknown[][];
}

/** A gate whose `listShared` is read once at the start and once at the end, as the tool does. */
function context(options: FakeOptions): ToolContext {
  let listed = 0;
  const gate = {
    listShared: () => {
      listed += 1;
      if (listed === 2) options.afterReads?.();
      return options.shared.map((c) => ({ ...c, state: listed >= 2 && options.closedAfterReads?.includes(c.id) ? ('unavailable' as const) : ('available' as const) }));
    },
    checkToken: () => (options.tokenOk?.() === false ? 'ACCESS_OFF' : 'ok'),
    acquire: async (id: string) => {
      const failure = options.failWith?.(id);
      if (failure !== undefined) throw failure;
      return {
      client: { db: () => ({ command: async () => ({ databases: options.databases(id).map((name) => ({ name })) }) }) },
      signal: new AbortController().signal,
      assertStill: () => undefined,
      release: () => undefined,
      };
    },
  };
  return { gate: gate as unknown as AgentGate, session, signal: new AbortController().signal, log: { warn: (...args: unknown[]) => options.warned?.push(args) }, refs: { effective: () => [] }, notes: { effective: () => [] }, proposals: NO_PROPOSALS, noteProposals: NO_NOTE_PROPOSALS, queryRequests: NO_QUERY_REQUESTS, openLink: () => undefined };
}

const names = (count: number, prefix = 'db'): string[] => Array.from({ length: count }, (_, i) => `${prefix}${String(i).padStart(6, '0')}`);
const parse = (text: string) => JSON.parse(envelopeBody(text)) as { connections: Array<{ id: string; name: string; databases?: string[] | null; databasesTruncated?: true; databasesError?: string }> };

describe('list_connections bounds', () => {
  it('cuts a Connection with more databases than the listing limit, and says so', async () => {
    const out = await tool.run({}, context({ shared: [{ id: 'a', name: 'big' }], databases: () => names(LISTING_LIMIT + 1_000) }));
    const [row] = parse(out.text).connections;
    expect(row!.databases).toHaveLength(LISTING_LIMIT);
    expect(row!.databasesTruncated).toBe(true);
    expect(out).toMatchObject({ truncated: true, appliedLimits: ['limit'], count: 1 });
    expect(out.text).toContain('databasesTruncated');
  });

  it('opens with an app-written note when no Connection is shared, and only then', async () => {
    const empty = await tool.run({}, context({ shared: [], databases: () => [] }));
    expect(empty.text.split('\n')[0]).toBe("No Connection is shared with Agents yet. Ask the user to share one in L'Atelier (Agents page).");
    const some = await tool.run({}, context({ shared: [{ id: 'a', name: 'one' }], databases: () => ['d'] }));
    expect(some.text).not.toContain('No Connection is shared');
  });

  it('leaves a Connection at exactly the limit whole', async () => {
    const out = await tool.run({}, context({ shared: [{ id: 'a', name: 'edge' }], databases: () => names(LISTING_LIMIT) }));
    const [row] = parse(out.text).connections;
    expect(row!.databases).toHaveLength(LISTING_LIMIT);
    expect(row!.databasesTruncated).toBeUndefined();
    expect(out).toMatchObject({ truncated: false, appliedLimits: [] });
  });

  it('stops at the size budget, keeps whole Connections only, and names the cut', async () => {
    const shared = Array.from({ length: 40 }, (_, i) => ({ id: `c${i}`, name: `conn-${i}` }));
    // Each Connection is a few KiB, so the 64 KiB budget is reached after a handful and none is a stub.
    const long = (id: string) => names(100, `${id}-${'x'.repeat(40)}-`);
    const out = await tool.run({}, context({ shared, databases: long }));
    expect(Buffer.byteLength(envelopeBody(out.text))).toBeLessThanOrEqual(DEFAULT_RESPONSE_BYTES);
    const shown = parse(out.text).connections;
    expect(shown.length).toBeLessThan(40);
    expect(shown.length).toBe(out.count);
    expect(shown.map((c) => c.id)).toEqual(shared.slice(0, shown.length).map((c) => c.id));
    expect(out.appliedLimits).toEqual(['bytes']);
    expect(out.text).toContain(`stopped at the 64 KiB size limit after ${shown.length} of 40 Connections`);
    expect(out.text.split('\n')[0]).toMatch(/^Incomplete: /);
  });

  it('is not pretty-printed', async () => {
    const out = await tool.run({}, context({ shared: [{ id: 'a', name: 'one' }, { id: 'b', name: 'two' }], databases: () => ['x', 'y'] }));
    expect(envelopeBody(out.text)).toBe('{"connections":[{"id":"a","name":"one","state":"available","databases":["x","y"]},{"id":"b","name":"two","state":"available","databases":["x","y"]}]}');
    expect(out).toMatchObject({ truncated: false, appliedLimits: [], count: 2 });
    expect(out.text).not.toContain('Incomplete');
  });
});

describe('list_connections when the world changes during the call', () => {
  it('does not name a Connection that was unshared while the databases were being read', async () => {
    const shared = [{ id: 'a', name: 'kept' }, { id: 'b', name: 'LEAK-NAME' }];
    const out = await tool.run(
      {},
      context({ shared, databases: () => ['LEAK-DB'], afterReads: () => void shared.pop() }),
    );
    expect(parse(out.text).connections.map((c) => c.id)).toEqual(['a']);
    expect(out.text).not.toContain('LEAK-NAME');
    expect(out.count).toBe(1);
  });

  it('shows a Connection that closed after its lookup as unavailable, without its database names', async () => {
    const out = await tool.run(
      {},
      context({ shared: [{ id: 'a', name: 'open' }, { id: 'b', name: 'closing' }], databases: (id) => [`LEAK-${id}`], closedAfterReads: ['b'] }),
    );
    expect(parse(out.text).connections).toEqual([
      { id: 'a', name: 'open', state: 'available', databases: ['LEAK-a'] },
      { id: 'b', name: 'closing', state: 'unavailable' },
    ]);
    expect(out.text).not.toContain('LEAK-b');
  });

  it('says nothing at all when the token went away meanwhile', async () => {
    let revoked = false;
    await expect(
      tool.run({}, context({ shared: [{ id: 'a', name: 'n' }], databases: () => ['d'], tokenOk: () => !revoked, afterReads: () => undefined })),
    ).resolves.toBeDefined();
    revoked = true;
    await expect(tool.run({}, context({ shared: [{ id: 'a', name: 'n' }], databases: () => ['d'], tokenOk: () => !revoked }))).rejects.toMatchObject({ code: 'ACCESS_OFF' });
  });
  describe('a Connection whose databases could not be read', () => {
    const select = () =>
      new MongoServerSelectionError('x', { servers: new Map(), type: 'Unknown', stale: false, compatible: true } as unknown as TopologyDescription);
    const row = async (failWith: () => unknown) => {
      const warned: unknown[][] = [];
      const out = await tool.run({}, context({ shared: [{ id: 'a', name: 'n' }], databases: () => [], failWith, warned }));
      return { row: parse(out.text).connections[0]!, warned };
    };

    it.each([
      ['BUSY', () => new AgentToolError('BUSY'), 'BUSY'],
      ['TIMEOUT', () => new AgentToolError('TIMEOUT'), 'TIMEOUT'],
      ['UNREACHABLE', () => new AgentToolError('UNREACHABLE'), 'UNREACHABLE'],
      ['a driver server selection failure', select, 'UNREACHABLE'],
      ['a server error', () => new MongoServerError({ message: 'm', code: 13, codeName: 'Unauthorized' }), 'DB_ERROR'],
      ['a plain Error', () => new Error('boom'), 'INTERNAL'],
      ['a Connection that stopped being shared', () => new AgentToolError('NOT_SHARED'), 'UNREACHABLE'],
      ['a Connection that is not open', () => new AgentToolError('NOT_OPEN'), 'UNREACHABLE'],
      ['a Connection that closed mid-call', () => new AgentToolError('CANCELLED', 'The Connection was closed or stopped being shared while this call ran.'), 'UNREACHABLE'],
      ['any other refusal', () => new AgentToolError('INVALID_INPUT'), 'DB_ERROR'],
      ['a refusal of a namespace', () => new AgentToolError('NAMESPACE_DENIED'), 'DB_ERROR'],
    ])('says why for %s', async (_what, failWith, code) => {
      const { row: r } = await row(failWith);
      expect(r).toEqual({ id: 'a', name: 'n', state: 'available', databases: null, databasesError: code });
    });

    it('logs the code and the error name, and nothing of the message', async () => {
      const { warned } = await row(() => new Error('LEAKMSG'));
      expect(JSON.stringify(warned)).not.toContain('LEAKMSG');
      expect(warned).toEqual([['agent', 'could not list the databases of a shared Connection', { errName: 'Error', code: 'INTERNAL' }]]);
    });

    it('leaves the other Connections alone, and shows no error on one that answered', async () => {
      const out = await tool.run(
        {},
        context({
          shared: [{ id: 'a', name: 'bad' }, { id: 'b', name: 'good' }],
          databases: () => ['x'],
          failWith: (id) => (id === 'a' ? new AgentToolError('BUSY') : undefined),
        }),
      );
      const [bad, good] = parse(out.text).connections;
      expect(bad).toMatchObject({ databases: null, databasesError: 'BUSY' });
      expect(good).toEqual({ id: 'b', name: 'good', state: 'available', databases: ['x'] });
    });

    it('still ends the call when Access is switched off', async () => {
      await expect(tool.run({}, context({ shared: [{ id: 'a', name: 'n' }], databases: () => [], failWith: () => new AgentToolError('ACCESS_OFF') }))).rejects.toMatchObject({
        code: 'ACCESS_OFF',
      });
    });
  });
});
