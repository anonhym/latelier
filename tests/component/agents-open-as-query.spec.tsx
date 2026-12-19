// X30 §5.2: Open as query fills the collection's tab with the Agent's query
// and never runs it, even when the query is the tab's own default `{}`, which
// a fresh tab would otherwise run on landing.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { notify } from '../../src/theme/notifications';
import { act, cleanup, fireEvent, screen, waitFor, within } from '../helpers/render';
import { collectionTabFixture, connectionFixture, uninstallAtelierMock, watchServerCalls } from '../helpers/atelierMock';
import { agentState, liveSession, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import { callRow } from '../helpers/agentProposalFixture';
import { requestAgentsPage } from '../../src/features/agents/agentsNav';
import { resetProposalStore } from '../../src/features/agents/proposalStore';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import { LIVE_COUNT_DEBOUNCE_MS } from '../../src/pages/Workspace/useLiveMatchCount';
import type { AgentCallRow, AgentQueryRequest, AggregationTabState, CollectionTab, CollectionTabState, ConnectionRuntime } from '@shared/types';

/**
 * Waits past the filter drawer's live-count debounce, so a "runs nothing"
 * check also catches a count of the Agent's filter, which comes half a
 * second after the tab fills, not at once.
 */
const pastLiveCount = () => act(async () => new Promise((r) => setTimeout(r, LIVE_COUNT_DEBOUNCE_MS + 150)));

afterEach(() => {
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
});

async function openAsQuery(call: AgentCallRow) {
  const USERS = collectionTabFixture({ id: 't-users', dbName: 'shop', collection: 'users', position: 0, isActive: true });
  const ORDERS = collectionTabFixture({ id: 't-orders', dbName: 'shop', collection: 'orders', position: 1 });
  // As main does: the tab opened, or reused, is the active one from then on.
  const open = async (): Promise<CollectionTab> => {
    USERS.isActive = false;
    ORDERS.isActive = true;
    return ORDERS;
  };
  const openCollection = vi.fn(open);
  const openAggregation = vi.fn(open);
  const find = vi.fn<(input: { skip: number; limit: number }) => Promise<{ documents: never[]; durationMs: number; hasMore: boolean }>>(async () => ({
    documents: [],
    durationMs: 1,
    hasMore: false,
  }));
  const ws = mountAgentsWorkspace({
    tabs: [USERS, ORDERS],
    state: agentState({ sessions: [liveSession({ id: 's1', tokenId: 't-a' })], tokens: [token('t-a', 'laptop-claude')] }),
    overrides: {
      tabs: { openCollection, openAggregation, setActive: async (id: string) => ({ id }) },
      agentAccess: { listCalls: async (q) => (q.before ? [] : [call]) },
      query: { find } as never,
    },
  });
  await screen.findByRole('tab', { name: /users/ });
  act(() => requestAgentsPage({ kind: 'session', sessionId: 's1', tokenId: 't-a' }));
  const row = await screen.findByTestId('activity-row');
  fireEvent.click(row);
  const server = watchServerCalls(ws.api);
  // The tab in front when the page opened ran its own default query; only what follows is the open's.
  find.mockClear();
  fireEvent.click(within(row).getByRole('button', { name: 'Open as query' }));
  await waitFor(() => expect(openCollection.mock.calls.length + openAggregation.mock.calls.length).toBeGreaterThan(0));
  return { server, openCollection, openAggregation, find };
}

describe('Open as query', () => {
  it('fills the tab with the filter, sort and projection, and runs nothing', async () => {
    const { server } = await openAsQuery(
      callRow({
        connectionId: 'c1',
        request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', filter: { status: 'shipped' }, sort: { at: -1 } }),
      }),
    );
    await waitFor(() => expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{"status":"shipped"}'));
    expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy();
    // The strip tags it as an Agent's until the user's first Run.
    expect(within(screen.getByRole('tab', { name: /orders/ })).getByTestId('tab-agent-tag')).toBeTruthy();
    // Long enough for an auto-run to have fired.
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.'))).toEqual([]);
  });

  it('carries the skip the Agent sent, and runs from it only when the user presses Run', async () => {
    const { find } = await openAsQuery(
      callRow({
        connectionId: 'c1',
        request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', filter: { status: 'shipped' }, limit: 20, skip: 40 }),
      }),
    );
    // The Skip pill is set, so it sits in the row; the pager adds its pages to it.
    expect(await screen.findByRole('button', { name: 'Skip: 40' })).toBeTruthy();
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(find).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('query-run-btn'));
    await waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    expect(find.mock.calls[0]![0]).toMatchObject({ skip: 40, limit: 20 });
  });

  it('leaves the tab\'s skip at none when the Agent sent none', async () => {
    await openAsQuery(
      callRow({ connectionId: 'c1', request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', filter: { a: 1 } }) }),
    );
    await waitFor(() => expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{"a":1}'));
    expect(screen.queryByRole('button', { name: /^Skip: / })).toBeNull();
  });

  it('opens a pipeline on the Aggregation view with the same Agent tag', async () => {
    const { openCollection, openAggregation } = await openAsQuery(
      callRow({
        connectionId: 'c1',
        tool: 'aggregate',
        request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', pipeline: [{ $match: { status: 'shipped' } }] }),
      }),
    );
    expect(openCollection).not.toHaveBeenCalled();
    expect(openAggregation).toHaveBeenCalledWith(expect.objectContaining({ dbName: 'shop', collection: 'orders' }));
    await waitFor(() => expect(within(screen.getByRole('tab', { name: /orders/ })).getByTestId('tab-agent-tag')).toBeTruthy());
  });

  it('runs nothing for an empty filter either, which a fresh tab would run on landing', async () => {
    const { server } = await openAsQuery(
      callRow({ connectionId: 'c1', tool: 'count', request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders' }) }),
    );
    await waitFor(() => expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy());
    expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{}');
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.'))).toEqual([]);
  });
});

describe('Open as query into the launch-restored tab', () => {
  it('does not run the Agent\'s filter when the tab\'s closed Connection connects later', async () => {
    // The tab in front at launch, on a Connection that is not open: the restore waits to run it.
    const ORDERS = collectionTabFixture({ id: 't-orders', dbName: 'shop', collection: 'orders', position: 0, isActive: true });
    const status = new Set<(e: ConnectionRuntime) => void>();
    const ws = mountAgentsWorkspace({
      tabs: [ORDERS],
      connections: [connectionFixture({ id: 'c1', status: 'disconnected' })],
      state: agentState({ sessions: [liveSession({ id: 's1', tokenId: 't-a' })], tokens: [token('t-a', 'laptop-claude')] }),
      overrides: {
        tabs: { openCollection: async (): Promise<CollectionTab> => ORDERS, setActive: async (id: string) => ({ id }) },
        mongo: {
          connect: async (id: string) => ({ id, status: 'disconnected' }),
          onStatus: (cb: (e: ConnectionRuntime) => void) => {
            status.add(cb);
            return () => status.delete(cb);
          },
        } as never,
        agentAccess: {
          listCalls: async (q) =>
            q.before
              ? []
              : [callRow({ connectionId: 'c1', request: JSON.stringify({ connectionId: 'c1', database: 'shop', collection: 'orders', filter: { status: 'shipped' } }) })],
        },
      },
    });
    await screen.findByRole('tab', { name: /orders/ });
    const server = watchServerCalls(ws.api);
    act(() => requestAgentsPage({ kind: 'session', sessionId: 's1', tokenId: 't-a' }));
    const row = await screen.findByTestId('activity-row');
    fireEvent.click(row);
    fireEvent.click(within(row).getByRole('button', { name: 'Open as query' }));
    await waitFor(() => expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy());
    await act(async () => new Promise((r) => setTimeout(r, 20)));

    // The user connects it later; the restore must not take the Agent's query for the user's own.
    act(() => {
      for (const cb of status) cb({ id: 'c1', status: 'connected' } as ConnectionRuntime);
    });
    await waitFor(() => expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{"status":"shipped"}'));
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.'))).toEqual([]);
  });
});

describe('an Agent-seeded tab across a relaunch', () => {
  const SEEDED: CollectionTabState = {
    view: 'Tree',
    builder: { projection: [], sort: '', limit: '' },
    queryRaw: '{"status":"shipped"}',
    page: 0,
    pageSize: 50,
    activeBuilderTab: 'Builder',
    agentSeeded: true,
  };

  /**
   * A launch with the orders tab restored in front, on an open Connection.
   * `stored` is the tab's persisted state; each `tabs.update` merges into it
   * through JSON, as main writes `state_json`, so a cleared field is gone.
   */
  function launch(stored: { state: CollectionTabState }) {
    const ORDERS = collectionTabFixture({ id: 't-orders', dbName: 'shop', collection: 'orders', isActive: true, state: stored.state });
    const ws = mountAgentsWorkspace({
      tabs: [ORDERS],
      overrides: {
        tabs: {
          update: async (_id: string, patch: { state: Partial<CollectionTabState> }) => {
            stored.state = JSON.parse(JSON.stringify({ ...stored.state, ...patch.state })) as CollectionTabState;
            return { ...ORDERS, state: stored.state };
          },
        } as never,
      },
    });
    return watchServerCalls(ws.api);
  }
  const finds = (server: { calls: string[] }) => server.calls.filter((c) => c === 'query.find');

  it('does not run on launch, and after the user runs it once, a later launch restores as normal', async () => {
    const stored = { state: SEEDED };
    let server = launch(stored);
    await waitFor(() => expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{"status":"shipped"}'));
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.'))).toEqual([]);

    // The user's Run: it runs, and the mark is gone from the stored state.
    fireEvent.click(screen.getByTestId('query-run-btn'));
    await waitFor(() => expect(finds(server)).toHaveLength(1));
    await waitFor(() => expect('agentSeeded' in stored.state).toBe(false), { timeout: 2000 });
    expect(stored.state.queryRaw).toBe('{"status":"shipped"}');

    // Relaunch: the restore runs the user's query in front, as for any tab.
    cleanup();
    uninstallAtelierMock();
    server = launch(stored);
    await waitFor(() => expect(finds(server)).toHaveLength(1));
  });
});

describe('Open on a Query request (X30 §20)', () => {
  const queryRequest: AgentQueryRequest = {
    id: 'q1',
    sessionId: 's1',
    tokenName: 'laptop-claude',
    clientName: 'claude-code',
    folder: null,
    connectionId: 'c1',
    connectionName: 'Shop',
    database: 'shop',
    collection: 'orders',
    kind: 'find',
    reason: null,
    createdAt: new Date().toISOString(),
  };

  function mountWithRequest(seedRequest: string, kind: 'find' | 'aggregate' = 'find') {
    const USERS = collectionTabFixture({ id: 't-users', dbName: 'shop', collection: 'users', position: 0, isActive: true });
    const ORDERS = collectionTabFixture({ id: 't-orders', dbName: 'shop', collection: 'orders', position: 1 });
    const open = async (): Promise<CollectionTab> => {
      USERS.isActive = false;
      ORDERS.isActive = true;
      return ORDERS;
    };
    const openCollection = vi.fn(open);
    // As main does: the tab opens on its Aggregation view, seeded with what the renderer sent.
    const openAggregation = vi.fn(async (input: { initialState?: Partial<AggregationTabState> }): Promise<CollectionTab> => {
      await open();
      ORDERS.state = { ...ORDERS.state, activeView: 'aggregation', aggregation: { ...DEFAULT_AGGREGATION_TAB_STATE, ...input.initialState } };
      return ORDERS;
    });
    const openQueryRequest = vi.fn(async () => ({ kind, connectionId: 'c1', database: 'shop', collection: 'orders', request: seedRequest }));
    const ws = mountAgentsWorkspace({
      tabs: [USERS, ORDERS],
      state: agentState({
        sessions: [liveSession({ id: 's1', tokenId: 't-a' })],
        tokens: [token('t-a', 'laptop-claude')],
        queryRequests: [{ ...queryRequest, kind }],
      }),
      overrides: {
        tabs: { openCollection, openAggregation, setActive: async (id: string) => ({ id }) },
        agentAccess: { openQueryRequest },
      },
    });
    return { ws, openCollection, openAggregation, openQueryRequest };
  }

  it('from Needs you fills the tab with the Agent’s find, and runs nothing', async () => {
    const m = mountWithRequest('{"filter":{"status":"open"},"limit":20}');
    await screen.findByRole('tab', { name: /users/ });
    act(() => requestAgentsPage({ kind: 'home' }));
    const row = await screen.findByTestId('needs-you-query');
    const server = watchServerCalls(m.ws.api);
    fireEvent.click(within(row).getByRole('button', { name: /^Open: / }));
    await waitFor(() => expect(m.openCollection).toHaveBeenCalled());
    // Kept while the tab fills, then taken.
    expect(m.openQueryRequest).toHaveBeenNthCalledWith(1, { id: 'q1', keep: true });
    await waitFor(() => expect(m.openQueryRequest).toHaveBeenNthCalledWith(2, { id: 'q1' }));
    await waitFor(() => expect((document.getElementById('query-bar-filter') as HTMLTextAreaElement | null)?.value).toBe('{"status":"open"}'));
    expect(within(screen.getByRole('tab', { name: /orders/ })).getByTestId('tab-agent-tag')).toBeTruthy();
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.') || c.startsWith('aggregate.'))).toEqual([]);
  });

  it('from its toast in Databases mode opens an aggregation on the Aggregation view, unrun', async () => {
    const m = mountWithRequest('{"pipeline":[{"$match":{"status":"open"}}]}', 'aggregate');
    await screen.findByRole('tab', { name: /users/ });
    const card = await screen.findByTestId('agent-toast-query');
    // The tab in front at launch runs its own default query; only what follows is the open's.
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    const server = watchServerCalls(m.ws.api);
    fireEvent.click(within(card).getByRole('button', { name: /^Open: / }));
    await waitFor(() => expect(m.openAggregation).toHaveBeenCalledWith(expect.objectContaining({ dbName: 'shop', collection: 'orders' })));
    expect(m.openCollection).not.toHaveBeenCalled();
    await waitFor(() => expect(within(screen.getByRole('tab', { name: /orders/ })).getByTestId('tab-agent-tag')).toBeTruthy());
    await pastLiveCount();
    expect(server.calls.filter((c) => c.startsWith('query.') || c.startsWith('aggregate.'))).toEqual([]);
  });

  it('keeps the request when the tab cannot be opened, so the user can try again', async () => {
    const error = vi.spyOn(notify, 'error').mockImplementation(() => undefined as never);
    const m = mountWithRequest('{"filter":{"status":"open"}}');
    m.openCollection.mockRejectedValueOnce(new Error('tab limit reached'));
    await screen.findByRole('tab', { name: /users/ });
    act(() => requestAgentsPage({ kind: 'home' }));
    const row = await screen.findByTestId('needs-you-query');
    fireEvent.click(within(row).getByRole('button', { name: /^Open: / }));
    await waitFor(() => expect(error).toHaveBeenCalledWith('tab limit reached', expect.objectContaining({ title: 'Could not open the query' })));
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    // Only the keeping read ran: nothing took the request out of main.
    expect(m.openQueryRequest.mock.calls).toEqual([[{ id: 'q1', keep: true }]]);
  });
});
