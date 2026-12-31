// X32 §6: a `latelier://` link lands where it points, and only navigates: a
// closed Connection stays closed, and a link to nothing says so.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '../helpers/render';
import { collectionTabFixture, connectionFixture, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, liveSession, mountAgentsWorkspace, token } from '../helpers/agentsWorkspace';
import { backer, callRow, proposal } from '../helpers/agentProposalFixture';
import { requestAgentsPage } from '../../src/features/agents/agentsNav';
import { resetProposalStore } from '../../src/features/agents/proposalStore';
import { rerunCollection } from '../../src/pages/Workspace/undoStore';
import { notify } from '../../src/theme/notifications';
import { NOWHERE_MESSAGE } from '../../src/features/appLinks/landAppLink';
import type { AgentProposalsQuery, AgentSessionDetail, CollectionTab, CollectionTabState, ConnectionRuntime, ReceivedAppLink, ServerTab, WorkspaceTab } from '@shared/types';

const OPEN_ID = '11111111-1111-4111-8111-111111111111';
const CLOSED_ID = '22222222-2222-4222-8222-222222222222';
const UNKNOWN_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const CALL_ID = '55555555-5555-4555-8555-555555555555';
const PROPOSAL_ID = '66666666-6666-4666-8666-666666666666';

const OPEN = connectionFixture({ id: OPEN_ID, name: 'Shop', status: 'connected' });
const CLOSED = connectionFixture({ id: CLOSED_ID, name: 'Archive', status: 'disconnected' });

afterEach(() => {
  uninstallAtelierMock();
  resetProposalStore();
  vi.restoreAllMocks();
});

/**
 * Mounts the Workspace with `link` held in main. No tab is open, so nothing
 * connects at launch, and `mongo.connect` is a spy any connect would hit.
 */
function mountWithLink(link: ReceivedAppLink, overrides: Parameters<typeof mountAgentsWorkspace>[0] = {}) {
  let held: ReceivedAppLink | null = link;
  const pings = new Set<() => void>();
  const takePendingLink = vi.fn(async () => {
    const out = held;
    held = null;
    return out;
  });
  const connect = vi.fn(async (id: string) => ({ id, status: 'connected' as const }));
  // The tab list main answers from: a server tab opened by a landing joins it.
  const tabs: WorkspaceTab[] = [];
  const openCollection = vi.fn(async (input: { connectionId: string; dbName: string; collection: string }) => {
    const tab = collectionTabFixture({
      id: 'tab-new',
      connectionId: input.connectionId,
      dbName: input.dbName,
      collection: input.collection,
      position: tabs.length,
      isActive: true,
    });
    tabs.push(tab);
    return tab;
  });
  const openServer = vi.fn(async ({ connectionId }: { connectionId: string }) => {
    const tab: ServerTab = {
      id: `server-${connectionId}`,
      kind: 'server',
      connectionId,
      dbName: '',
      collection: '',
      position: tabs.length,
      isActive: true,
      openedAt: '2026-12-18T10:00:00.000Z',
      pinned: false,
      state: { section: 'overview' },
    };
    tabs.push(tab);
    return tab;
  });
  const info = vi.spyOn(notify, 'info').mockImplementation(() => undefined as never);
  const error = vi.spyOn(notify, 'error').mockImplementation(() => undefined as never);
  const ws = mountAgentsWorkspace({
    connections: [OPEN, CLOSED],
    tabs,
    ...overrides,
    overrides: {
      ...overrides.overrides,
      app: {
        takePendingLink,
        onOpenLink: (cb: () => void) => {
          pings.add(cb);
          return () => pings.delete(cb);
        },
      } as never,
      mongo: { connect, ...(overrides.overrides?.mongo ?? {}) } as never,
      tabs: { openCollection, openServer, ...(overrides.overrides?.tabs ?? {}) } as never,
    },
  });
  /** A link that reaches a running app: main holds it and pings. */
  const send = async (next: ReceivedAppLink) => {
    held = next;
    await act(async () => {
      for (const cb of pings) cb();
    });
  };
  return { ...ws, takePendingLink, connect, openCollection, openServer, info, error, send };
}

describe('a latelier:// link on the Workspace', () => {
  it('reveals a closed Connection in the navigator without connecting it', async () => {
    const m = mountWithLink({ kind: 'connection', connectionId: CLOSED_ID });
    await waitFor(() => expect(m.takePendingLink).toHaveBeenCalled());
    // A Saved Connection has no navigator root until it has a tab: its server overview gives it one.
    await waitFor(() => expect(m.openServer).toHaveBeenCalledWith({ connectionId: CLOSED_ID }));
    const item = await screen.findByRole('treeitem', { name: /Archive/ });
    await waitFor(() => expect(item.getAttribute('aria-expanded')).toBe('true'));
    expect(screen.getByRole('tab', { name: 'Databases', selected: true })).toBeTruthy();
    expect(m.connect).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
  });

  it('gives a pinned closed Connection its server overview too, though it already has a root, and does not connect it', async () => {
    const m = mountWithLink(
      { kind: 'connection', connectionId: CLOSED_ID },
      { prefs: { 'ui.connections.pinned': [CLOSED_ID] } },
    );
    await waitFor(() => expect(m.openServer).toHaveBeenCalledWith({ connectionId: CLOSED_ID }));
    const item = await screen.findByRole('treeitem', { name: /Archive.*Not connected.*Pinned/ });
    await waitFor(() => expect(item.getAttribute('aria-expanded')).toBe('true'));
    expect(screen.getAllByRole('treeitem', { name: /Archive/ })).toHaveLength(1);
    expect(m.connect).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
  });

  it('reveals an open Connection in the navigator, with no tab opened for it', async () => {
    const m = mountWithLink({ kind: 'connection', connectionId: OPEN_ID });
    const item = await screen.findByRole('treeitem', { name: /Shop/ });
    await waitFor(() => expect(item.getAttribute('aria-expanded')).toBe('true'));
    expect(m.openServer).not.toHaveBeenCalled();
    expect(m.connect).not.toHaveBeenCalled();
  });

  it('reveals the Connection of a collection link on a closed Connection, says to open it, and does not connect', async () => {
    const m = mountWithLink({ kind: 'collection', connectionId: CLOSED_ID, database: 'old', collection: 'orders' });
    await waitFor(() => expect(m.info).toHaveBeenCalledWith('Open the Connection to see old.orders.'));
    const item = await screen.findByRole('treeitem', { name: /Archive/ });
    await waitFor(() => expect(item.getAttribute('aria-expanded')).toBe('true'));
    expect(m.openCollection).not.toHaveBeenCalled();
    expect(m.connect).not.toHaveBeenCalled();
  });

  it("opens a collection link's tab on an open Connection, unrun, without connecting anything", async () => {
    const find = vi.fn(async () => ({ docs: [], count: 0 }));
    const m = mountWithLink({ kind: 'collection', connectionId: OPEN_ID, database: 'shop', collection: 'orders' }, { overrides: { query: { find } as never } });
    await waitFor(() =>
      expect(m.openCollection).toHaveBeenCalledWith(expect.objectContaining({ connectionId: OPEN_ID, dbName: 'shop', collection: 'orders' })),
    );
    // The tab is on screen: the landing is done, and the link carried no query to run.
    expect(await screen.findByRole('tab', { name: /orders/ })).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(find).not.toHaveBeenCalled();
    expect(m.connect).not.toHaveBeenCalled();
    expect(m.error).not.toHaveBeenCalled();
  });

  it.each([
    ['admin', 'users'],
    ['local', 'startup_log'],
    ['config', 'settings'],
    ['shop', 'system.profile'],
  ])('says a collection link to %s.%s points nowhere and opens no tab', async (database, collection) => {
    const find = vi.fn(async () => ({ docs: [], count: 0 }));
    const m = mountWithLink({ kind: 'collection', connectionId: OPEN_ID, database, collection }, { overrides: { query: { find } as never } });
    await waitFor(() => expect(m.error).toHaveBeenCalledWith(NOWHERE_MESSAGE));
    expect(m.openCollection).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(m.connect).not.toHaveBeenCalled();
  });

  it('opens a session link on its page', async () => {
    const detail: AgentSessionDetail = {
      session: {
        id: SESSION_ID,
        tokenId: 't1',
        tokenName: 'laptop-claude',
        clientName: 'claude-code',
        clientVersion: '2.0.1',
        folder: '~/shop',
        startedAt: '2026-12-18T09:00:00.000Z',
        endedAt: '2026-12-18T09:30:00.000Z',
        endReason: 'client-closed',
        callCount: 0,
        refusedCount: 0,
        failedCount: 0,
        lastCallAt: null,
      },
      olderId: null,
      newerId: null,
    } as AgentSessionDetail;
    const getSession = vi.fn(async () => detail);
    const m = mountWithLink(
      { kind: 'session', sessionId: SESSION_ID },
      { state: agentState({ tokens: [token('t1', 'laptop-claude')] }), overrides: { agentAccess: { getSession } as never } },
    );
    expect(await screen.findByTestId('agents-page-session')).toBeTruthy();
    expect(getSession).toHaveBeenCalledWith({ id: SESSION_ID });
    expect(m.error).not.toHaveBeenCalled();
  });

  it('opens a Proposal link in Needs you', async () => {
    const list = vi.fn(async (q: AgentProposalsQuery) =>
      q.before ? [] : [proposal({ id: PROPOSAL_ID, connectionId: OPEN_ID, backers: [backer({ sessionId: null })] })],
    );
    const m = mountWithLink(
      { kind: 'proposal', proposalId: PROPOSAL_ID },
      { state: agentState({ tokens: [token('t1', 'laptop-claude')] }), overrides: { agentProposals: { list, onChanged: () => () => {} } as never } },
    );
    const row = await screen.findByTestId('needs-you-proposal');
    expect(row.dataset.proposalId).toBe(PROPOSAL_ID);
    expect(within(row).getByRole('button', { name: 'Review' }).getAttribute('aria-expanded')).toBe('true');
    expect(m.error).not.toHaveBeenCalled();
  });

  it('opens a call link on All activity with its detail open', async () => {
    const listCalls = vi.fn(async () => [callRow({ id: CALL_ID, connectionId: OPEN_ID, sessionId: null })]);
    mountWithLink(
      { kind: 'call', callId: CALL_ID },
      { state: agentState({ sessions: [liveSession()], sessionCount: 1 }), overrides: { agentAccess: { listCalls } as never } },
    );
    const page = await screen.findByTestId('agents-page-activity');
    expect(await within(page).findByTestId('activity-detail')).toBeTruthy();
  });

  describe('a call link that lands while All activity is showing', () => {
    const CALL_B = '77777777-7777-4777-8777-777777777777';
    const rowsAB = () => [
      callRow({ id: CALL_ID, connectionId: OPEN_ID, sessionId: null, ts: '2026-12-18T10:00:00.000Z' }),
      callRow({ id: CALL_B, connectionId: OPEN_ID, sessionId: null, ts: '2026-12-18T09:00:00.000Z' }),
    ];
    const mountOnActivity = (first: string) =>
      mountWithLink(
        { kind: 'call', callId: first },
        { state: agentState({ sessions: [liveSession()], sessionCount: 1 }), overrides: { agentAccess: { listCalls: async () => rowsAB() } as never } },
      );
    const rowOf = (id: string) => screen.getAllByTestId('activity-row').find((r) => r.dataset.callId === id)!;
    const expanded = (id: string) => rowOf(id).getAttribute('aria-expanded');

    it('opens a different call, and closes the one the first link opened', async () => {
      const m = mountOnActivity(CALL_ID);
      await screen.findAllByTestId('activity-row');
      await waitFor(() => expect(expanded(CALL_ID)).toBe('true'));
      await m.send({ kind: 'call', callId: CALL_B });
      await waitFor(() => expect(expanded(CALL_B)).toBe('true'));
      expect(expanded(CALL_ID)).toBe('false');
      // The list's highlight moves to the new call too, as it did for the first link.
      const active = () => document.getElementById(screen.getByRole('grid').getAttribute('aria-activedescendant')!)?.dataset.callId;
      await waitFor(() => expect(active()).toBe(CALL_B));
      expect(m.error).not.toHaveBeenCalled();
    });

    it('opens the same call again when its link lands a second time after the user closed it', async () => {
      const m = mountOnActivity(CALL_ID);
      await screen.findAllByTestId('activity-row');
      await waitFor(() => expect(expanded(CALL_ID)).toBe('true'));
      fireEvent.click(rowOf(CALL_ID));
      await waitFor(() => expect(expanded(CALL_ID)).toBe('false'));
      await m.send({ kind: 'call', callId: CALL_ID });
      await waitFor(() => expect(expanded(CALL_ID)).toBe('true'));
      expect(m.error).not.toHaveBeenCalled();
    });

    it('opens the call of a second link after the user filtered the list', async () => {
      const m = mountOnActivity(CALL_ID);
      await screen.findAllByTestId('activity-row');
      await waitFor(() => expect(expanded(CALL_ID)).toBe('true'));
      fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
      await waitFor(() => expect((screen.getByRole('radio', { name: 'Failed' }) as HTMLInputElement).checked).toBe(true));
      await m.send({ kind: 'call', callId: CALL_B });
      // The link names no filter: none may hide the call.
      await waitFor(() => expect((screen.getByRole('radio', { name: 'All' }) as HTMLInputElement).checked).toBe(true));
      await waitFor(() => expect(expanded(CALL_B)).toBe('true'));
    });

    it('does not forget the filters the user had, when a call link passes through', async () => {
      const m = mountOnActivity(CALL_ID);
      await screen.findAllByTestId('activity-row');
      fireEvent.click(screen.getByRole('radio', { name: 'Refused' }));
      await m.send({ kind: 'call', callId: CALL_B });
      await waitFor(() => expect(expanded(CALL_B)).toBe('true'));
      expect((screen.getByRole('radio', { name: 'All' }) as HTMLInputElement).checked).toBe(true);
      // A bare visit to All activity brings back where the user left it.
      fireEvent.click(screen.getByTestId('agents-sidebar-home'));
      await screen.findByTestId('agents-home');
      fireEvent.click(await screen.findByRole('button', { name: 'All activity' }));
      await screen.findByTestId('agents-page-activity');
      expect((screen.getByRole('radio', { name: 'Refused' }) as HTMLInputElement).checked).toBe(true);
    });
  });

  it('says a call link names a call that is not among the loaded rows', async () => {
    const listCalls = vi.fn(async () => [callRow({ id: 'k-other', sessionId: null })]);
    mountWithLink({ kind: 'call', callId: CALL_ID }, { overrides: { agentAccess: { listCalls } as never } });
    const page = await screen.findByTestId('agents-page-activity');
    expect((await within(page).findByTestId('activity-seek-missing')).textContent).toMatch(/not in the/);
  });

  it.each([
    ['an invalid link', { kind: 'invalid' }],
    ['a Connection id that matches no Connection', { kind: 'connection', connectionId: UNKNOWN_ID }],
    ['a collection on no Connection', { kind: 'collection', connectionId: UNKNOWN_ID, database: 'd', collection: 'c' }],
  ] as Array<[string, ReceivedAppLink]>)('says %s points nowhere, and does nothing else', async (_label, link) => {
    const m = mountWithLink(link);
    await waitFor(() => expect(m.error).toHaveBeenCalledWith(NOWHERE_MESSAGE));
    expect(m.connect).not.toHaveBeenCalled();
    expect(m.openCollection).not.toHaveBeenCalled();
    expect(screen.queryByTestId('agents-page-session')).toBeNull();
  });

  it('says a session the Read Log does not have points nowhere', async () => {
    const m = mountWithLink({ kind: 'session', sessionId: UNKNOWN_ID }, { overrides: { agentAccess: { getSession: async () => null } as never } });
    await waitFor(() => expect(m.error).toHaveBeenCalledWith(NOWHERE_MESSAGE));
    expect(screen.queryByTestId('agents-page-session')).toBeNull();
  });

  it('takes a link sent to the running app on its ping, once', async () => {
    const m = mountWithLink({ kind: 'invalid' });
    await waitFor(() => expect(m.error).toHaveBeenCalledTimes(1));
    await m.send({ kind: 'connection', connectionId: CLOSED_ID });
    const item = await screen.findByRole('treeitem', { name: /Archive/ });
    await waitFor(() => expect(item.getAttribute('aria-expanded')).toBe('true'));
    expect(m.error).toHaveBeenCalledTimes(1);
    expect(m.connect).not.toHaveBeenCalled();
  });
});

// The hold a landing puts on its tab is stored with the tab, so it outlives a
// tab switch and a relaunch, and ends with the user's first Run.
describe('a collection tab opened without a query', () => {
  const filterBox = () => document.getElementById('query-bar-filter') as HTMLTextAreaElement | null;
  const settle = (ms = 100) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const LINK: ReceivedAppLink = { kind: 'collection', connectionId: OPEN_ID, database: 'shop', collection: 'orders' };

  function storedTab(id: string, collection: string, over: Partial<CollectionTab> = {}): CollectionTab {
    return collectionTabFixture({ id, connectionId: OPEN_ID, dbName: 'shop', collection, ...over });
  }

  /**
   * One launch over `tabs`, the rows main has stored. Updates merge into them
   * through JSON, as main writes `state_json`, so a cleared field is gone.
   */
  function launch(tabs: CollectionTab[], link: ReceivedAppLink | null, find = vi.fn(async () => ({ documents: [], durationMs: 1, hasMore: false })), connectsLater = false) {
    let held = link;
    const status = new Set<(e: ConnectionRuntime) => void>();
    const pings = new Set<() => void>();
    const activate = (id: string) => {
      for (const t of tabs) t.isActive = t.id === id;
    };
    const openCollection = vi.fn(async (input: { dbName: string; collection: string }) => {
      let tab = tabs.find((t) => t.collection === input.collection);
      if (!tab) {
        tab = storedTab(`t-${input.collection}`, input.collection, { position: tabs.length });
        tabs.push(tab);
      }
      activate(tab.id);
      return tab;
    });
    const ws = mountAgentsWorkspace({
      connections: [connectsLater ? { ...OPEN, status: 'disconnected' } : OPEN],
      tabs,
      state: agentState({ sessions: [liveSession()], tokens: [token('t1', 'laptop-claude')] }),
      overrides: {
        app: {
          takePendingLink: async () => {
            const out = held;
            held = null;
            return out;
          },
          onOpenLink: (cb: () => void) => {
            pings.add(cb);
            return () => pings.delete(cb);
          },
        } as never,
        query: { find } as never,
        mongo: {
          connect: async (id: string) => ({ id, status: connectsLater ? 'disconnected' : 'connected' }),
          onStatus: (cb: (e: ConnectionRuntime) => void) => {
            status.add(cb);
            return () => status.delete(cb);
          },
        } as never,
        agentAccess: {
          listCalls: async (q: { before?: unknown }) =>
            q.before ? [] : [callRow({ connectionId: OPEN_ID, request: JSON.stringify({ connectionId: OPEN_ID, database: 'shop', collection: 'orders' }) })],
        } as never,
        tabs: {
          openCollection,
          setActive: async (id: string) => {
            activate(id);
            return { id };
          },
          update: async (id: string, patch: { state: Partial<CollectionTabState> }) => {
            const tab = tabs.find((t) => t.id === id)!;
            tab.state = JSON.parse(JSON.stringify({ ...tab.state, ...patch.state })) as CollectionTabState;
            return tab;
          },
        } as never,
      },
    });
    const send = (next: ReceivedAppLink) =>
      act(async () => {
        held = next;
        for (const cb of pings) cb();
      });
    const foundIn = (collection: string) =>
      (find.mock.calls as unknown as Array<[{ collection: string }]>).filter(([input]) => input.collection === collection).length;
    const connected = () =>
      act(async () => {
        for (const cb of status) cb({ id: OPEN_ID, status: 'connected' } as ConnectionRuntime);
      });
    return { ...ws, send, connected, openCollection, foundIn };
  }
  /** Quits: the pending state is flushed by the unmount, then the next launch starts clean. */
  const quit = async () => {
    cleanup();
    await settle(0);
    uninstallAtelierMock();
  };
  const stateOf = (tabs: CollectionTab[], id: string) => tabs.find((t) => t.id === id)!.state;

  it('stays unrun after a relaunch when a link opened it, until the user runs it; the launch after that restores as normal', async () => {
    const tabs: CollectionTab[] = [];
    let app = launch(tabs, LINK);
    await waitFor(() => expect(filterBox()).toBeTruthy());
    await waitFor(() => expect(stateOf(tabs, 't-orders').heldUnrun).toBe(true), { timeout: 2000 });
    // A link need not come from an Agent, so the tab does not say it did.
    expect(screen.queryByTestId('tab-agent-tag')).toBeNull();
    expect(app.foundIn('orders')).toBe(0);
    await quit();

    app = launch(tabs, null);
    await waitFor(() => expect(filterBox()).toBeTruthy());
    await settle();
    expect(app.foundIn('orders')).toBe(0);
    fireEvent.click(screen.getByTestId('query-run-btn'));
    await waitFor(() => expect(app.foundIn('orders')).toBe(1));
    await waitFor(() => expect('heldUnrun' in stateOf(tabs, 't-orders')).toBe(false), { timeout: 2000 });
    await quit();

    app = launch(tabs, null);
    await waitFor(() => expect(app.foundIn('orders')).toBe(1));
  });

  it('is stored as held when Open collection on an Agent surface opened it', async () => {
    const tabs = [storedTab('t-users', 'users', { isActive: true })];
    const app = launch(tabs, null);
    await waitFor(() => expect(app.foundIn('users')).toBe(1));
    act(() => requestAgentsPage({ kind: 'session', sessionId: 's1', tokenId: 't1' }));
    const row = await screen.findByTestId('activity-row');
    fireEvent.click(row);
    fireEvent.click(within(row).getByRole('button', { name: 'Open collection' }));
    await waitFor(() => expect(app.openCollection).toHaveBeenCalled());
    await waitFor(() => expect(stateOf(tabs, 't-orders').heldUnrun).toBe(true), { timeout: 2000 });
    expect(app.foundIn('orders')).toBe(0);
  });

  it('stays unrun however often the user goes to another tab and back', async () => {
    const tabs = [storedTab('t-users', 'users', { isActive: true })];
    const app = launch(tabs, null);
    await waitFor(() => expect(app.foundIn('users')).toBe(1));
    await app.send(LINK);
    await waitFor(() => expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy());
    await settle();
    // Twice: a hold that is spent by the first return would run on the second.
    for (let round = 0; round < 2; round++) {
      fireEvent.click(screen.getByRole('tab', { name: /users/ }));
      await waitFor(() => expect(screen.getByRole('tab', { name: /users/, selected: true })).toBeTruthy());
      fireEvent.click(screen.getByRole('tab', { name: /orders/ }));
      await waitFor(() => expect(screen.getByRole('tab', { name: /orders/, selected: true })).toBeTruthy());
      await settle();
    }
    expect(app.foundIn('orders')).toBe(0);
  });

  // Leaving the Agents tab puts the stored tab in front at once, while main is still answering the open.
  describe('when it is the stored tab behind the Agents tab, never run since launch', () => {
    async function openSlowly(open: (tab: CollectionTab) => Promise<CollectionTab>) {
      const tabs = [storedTab('t-orders', 'orders', { isActive: true })];
      const app = launch(tabs, null, undefined, true);
      await screen.findByRole('tab', { name: /orders/ });
      act(() => requestAgentsPage({ kind: 'session', sessionId: 's1', tokenId: 't1' }));
      await screen.findByTestId('activity-row');
      await app.connected();
      await settle();
      expect(app.foundIn('orders')).toBe(0);
      app.openCollection.mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return open(tabs[0]!);
      });
      await app.send(LINK);
      await waitFor(() => expect(filterBox()).toBeTruthy());
      return { app, tabs };
    }

    it('runs nothing while the open is on its way, and holds the tab', async () => {
      const { app, tabs } = await openSlowly(async (tab) => tab);
      await waitFor(() => expect(stateOf(tabs, 't-orders').heldUnrun).toBe(true), { timeout: 2000 });
      expect(app.foundIn('orders')).toBe(0);
    });

    it('lets the tab in front run as usual when the open fails', async () => {
      vi.spyOn(notify, 'error').mockImplementation(() => undefined as never);
      const { app, tabs } = await openSlowly(() => Promise.reject(new Error('no such tab')));
      await waitFor(() => expect(app.foundIn('orders')).toBe(1));
      expect(stateOf(tabs, 't-orders').heldUnrun).toBeUndefined();
    });
  });

  it.each(['heldUnrun', 'agentSeeded'] as const)('is not run by an Undo or an Import in its collection while it is marked %s', async (mark) => {
    const orders = storedTab('t-orders', 'orders', { position: 1 });
    orders.state = { ...orders.state, [mark]: true };
    const tabs = [storedTab('t-users', 'users', { isActive: true }), orders];
    const app = launch(tabs, null);
    await waitFor(() => expect(app.foundIn('users')).toBe(1));
    act(() => {
      for (const collection of ['users', 'orders']) rerunCollection({ connectionId: OPEN_ID, dbName: 'shop', collection });
    });
    await waitFor(() => expect(app.foundIn('users')).toBe(2));
    await settle(400);
    expect(app.foundIn('orders')).toBe(0);
    expect(stateOf(tabs, 't-orders')[mark]).toBe(true);
  });

  it('does not hold a tab that has already run, or whose run is under way, when a link lands on it', async () => {
    const tabs = [storedTab('t-orders', 'orders', { isActive: true })];
    let finish = () => {};
    const find = vi.fn(() => new Promise<{ documents: never[]; durationMs: number; hasMore: boolean }>((resolve) => {
      finish = () => resolve({ documents: [], durationMs: 1, hasMore: false });
    }));
    const app = launch(tabs, null, find as never);
    await waitFor(() => expect(app.foundIn('orders')).toBe(1));
    // Its launch run is still in flight.
    await app.send(LINK);
    await waitFor(() => expect(app.openCollection).toHaveBeenCalledTimes(1));
    await settle(400);
    expect(stateOf(tabs, 't-orders').heldUnrun).toBeUndefined();
    // And once it has settled.
    await act(async () => finish());
    await app.send(LINK);
    await waitFor(() => expect(app.openCollection).toHaveBeenCalledTimes(2));
    await settle(400);
    expect(stateOf(tabs, 't-orders').heldUnrun).toBeUndefined();
    expect(app.foundIn('orders')).toBe(1);
  });
});
