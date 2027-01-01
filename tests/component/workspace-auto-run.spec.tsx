// Opening a collection tab auto-runs the base query so results render
// without a manual Run click — but only when the tab has never run
// (`lastRun == null`) and its filter/sort/limit/projection is still at the
// default (no saved query loaded in ahead of activation). The one exception
// is the tab in front when a launch restores the workspace: it runs once,
// whatever its filter.
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { IpcApi } from '@shared/ipc';
import { render, screen, waitFor, fireEvent, act } from '../helpers/render';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { CollectionTab } from '@shared/types';
import { removeCondition } from '../helpers/condRow';

const now = '2026-06-01T12:00:00.000Z';

function makeCollectionTab(overrides: Partial<CollectionTab> = {}): CollectionTab {
  return {
    id: 't1',
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'mydb',
    collection: 'users',
    position: 0,
    isActive: true,
    openedAt: now,
    pinned: false,
    state: {
      view: 'Tree',
      builder: {
        projection: [],
        sort: '',
        limit: '',
      },
      queryRaw: '{}',
      page: 0,
      pageSize: 50,
      activeBuilderTab: 'Builder',
    },
    ...overrides,
  };
}

const connections = [
  {
    id: 'c1',
    name: 'Local',
    color: '#1A6835',
    host: 'localhost',
    port: 27017,
    connectionType: 'standard' as const,
    readOnly: false,
    status: 'connected' as const,
  },
];

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

function mountWorkspace() {
  return render(
    <MemoryRouter initialEntries={['/workspace']}>
      <Workspace />
    </MemoryRouter>,
  );
}

describe('Workspace — auto-run on open', () => {
  it('AC1: a brand-new default-state tab auto-runs the base find without a manual Run click', async () => {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [{ _id: { $oid: 'abc123abc123abc123abc123' }, name: 'Alice' }],
      durationMs: 12,
      hasMore: false,
    }));

    installAtelierMock({
      tabs: {
        list: async () => [makeCollectionTab()],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: async () => connections },
      query: { find: findSpy, count: async () => ({ count: 1 }) },
    });

    const { container } = mountWorkspace();

    // No fireEvent.click anywhere — the find must fire on its own.
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    expect(findSpy.mock.calls[0]?.[0]?.filter).toBe('{}');

    // Results render (Tree view flattens `field:"value"` into one text node,
    // so match on the raw text content rather than an exact node).
    await waitFor(() => expect(container.textContent).toContain('Alice'));
  });

  it('AC2: switching between tabs that already have lastRun does not re-run any queries', async () => {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [],
      durationMs: 0,
      hasMore: false,
    }));
    const lastRun = { documents: [], durationMs: 5, ranAt: now };

    installAtelierMock({
      tabs: {
        list: async () => [
          makeCollectionTab({
            id: 't1',
            isActive: true,
            position: 0,
            state: { ...makeCollectionTab().state, lastRun },
          }),
          makeCollectionTab({
            id: 't2',
            collection: 'orders',
            isActive: false,
            position: 1,
            state: { ...makeCollectionTab().state, lastRun },
          }),
        ],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: async () => connections },
      query: { find: findSpy, count: async () => ({ count: 0 }) },
    });

    const { container } = mountWorkspace();

    await screen.findByTestId('query-run-btn');
    // Give any stray effect a chance to fire before we assert none did.
    await new Promise((r) => setTimeout(r, 50));
    expect(findSpy).not.toHaveBeenCalled();

    const tab2 = container.querySelector('[data-tab-id="t2"]');
    expect(tab2).toBeTruthy();
    fireEvent.click(tab2 as Element);

    await waitFor(() => expect(screen.getByTestId('query-run-btn')).toBeTruthy());
    await new Promise((r) => setTimeout(r, 50));
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('AC3: a tab that already holds results in memory does not auto-run', async () => {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [],
      durationMs: 0,
      hasMore: false,
    }));

    installAtelierMock({
      tabs: {
        list: async () => [
          makeCollectionTab({
            state: {
              ...makeCollectionTab().state,
              lastRun: {
                documents: [{ _id: { $oid: 'a'.repeat(24) }, name: 'Restored' }],
                durationMs: 9,
                ranAt: now,
              },
            },
          }),
        ],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: async () => connections },
      query: { find: findSpy, count: async () => ({ count: 1 }) },
    });

    const { container } = mountWorkspace();

    await waitFor(() => expect(container.textContent).toContain('Restored'));
    await new Promise((r) => setTimeout(r, 50));
    expect(findSpy).not.toHaveBeenCalled();
  });

  // W01 §14.10 — results are never persisted, so every restored tab has no
  // rows. The one in front runs once at launch, whatever its filter; the
  // others wait to be asked.
  const CUSTOM = '{"status":{"$eq":"active"}}';
  const customState = (queryRaw = CUSTOM) => ({ ...makeCollectionTab().state, queryRaw });
  function mountRestored(tabs: CollectionTab[], conns: Array<Omit<(typeof connections)[number], 'status'> & { status: string }> = connections) {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [],
      durationMs: 0,
      hasMore: false,
    }));
    installAtelierMock({
      tabs: {
        list: async () => tabs,
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: (async () => conns) as unknown as IpcApi['conn']['list'] },
      query: { find: findSpy, count: async () => ({ count: 0 }) },
    });
    return { ...mountWorkspace(), findSpy };
  }
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('AC4: the tab in front at launch runs its restored query once, whatever its filter', async () => {
    const { findSpy } = mountRestored([makeCollectionTab({ state: customState() })]);

    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    expect(findSpy.mock.calls[0]?.[0]?.filter).toBe(CUSTOM);
    await settle();
    expect(findSpy).toHaveBeenCalledTimes(1);
  });

  it('AC4: the focus then rests in that tab\'s filter editor, not on <body>', async () => {
    const { findSpy } = mountRestored([makeCollectionTab({ state: customState() })]);

    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('query-bar-input')));
  });

  // #1173 — the tabs can land before the Connections: the default query then
  // runs at once, and the Connection pane stands in for the Filter Bar until
  // the connect lands. `listed` releases the list; `status` is the pool's event.
  function mountBeforeConnections(opts: { connectOnLaunch?: boolean } = {}) {
    let listed: (conns: unknown[]) => void = () => {};
    const listeners = new Set<(runtime: { id: string; status: string }) => void>();
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({ documents: [], durationMs: 0, hasMore: false }));
    const connectSpy = vi.fn(async (id: string) => ({ id, status: 'connecting' }));
    installAtelierMock({
      tabs: {
        list: async () => [
          makeCollectionTab(),
          makeCollectionTab({ id: 't2', collection: 'orders', isActive: false, position: 1 }),
        ],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: (() => new Promise((res) => { listed = res; })) as unknown as IpcApi['conn']['list'] },
      mongo: {
        connect: connectSpy as unknown as IpcApi['mongo']['connect'],
        onStatus: ((cb: (runtime: { id: string; status: string }) => void) => { listeners.add(cb); return () => listeners.delete(cb); }) as unknown as IpcApi['mongo']['onStatus'],
      },
      prefs: {
        get: (async (key: string) =>
          key === 'ui.workspace.connectOnLaunch' ? (opts.connectOnLaunch ?? null) : null) as never,
      },
      query: { find: findSpy, count: async () => ({ count: 0 }) },
    });
    const view = mountWorkspace();
    return {
      ...view,
      findSpy,
      connectSpy,
      list: () => act(async () => listed([{ ...connections[0]!, status: 'unknown' }])),
      connected: () => act(async () => listeners.forEach((cb) => cb({ id: 'c1', status: 'connected' }))),
    };
  }

  it('AC4: the focus waits for a Filter Bar that the Connection pane is standing in for', async () => {
    const { findSpy, list, connected } = mountBeforeConnections();
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    await list();
    expect(screen.queryByTestId('query-bar-input')).toBeNull();

    await connected();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId('query-bar-input')));
  });

  it('AC4: that focus is dropped once the user is on another tab', async () => {
    const { findSpy, list, connected, container } = mountBeforeConnections();
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    await list();
    fireEvent.click(container.querySelector('[data-tab-id="t2"]') as Element);
    await settle();

    await connected();
    await screen.findByTestId('query-bar-input');
    await settle();
    expect(document.activeElement).not.toBe(screen.getByTestId('query-bar-input'));
  });

  // X16 §4.7 — "Connect on launch" off (#901).
  it('with "Connect on launch" off, nothing connects or runs until the user connects', async () => {
    const { findSpy, connectSpy, list, connected } = mountBeforeConnections({ connectOnLaunch: false });
    await settle();
    await list();
    await settle();
    expect(connectSpy).not.toHaveBeenCalled();
    expect(findSpy).not.toHaveBeenCalled();

    await connected();
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
  });

  it('with "Connect on launch" unset, the tab in front connects', async () => {
    const { connectSpy, list } = mountBeforeConnections();
    await settle();
    await list();
    await waitFor(() => expect(connectSpy).toHaveBeenCalledWith('c1'));
  });

  it('AC4: a restored query that cannot run does not run, and says it has not', async () => {
    const { findSpy, container } = mountRestored([makeCollectionTab({ state: customState('{"status":') })]);

    await screen.findByTestId('query-run-btn');
    await settle();
    expect(findSpy).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Run the query to see results');
  });

  it('AC4: a restored custom query does not run against a Connection that is not connected', async () => {
    const { findSpy, container } = mountRestored(
      [makeCollectionTab({ state: customState() })],
      [{ ...connections[0]!, status: 'disconnected' }],
    );

    await waitFor(() => expect(container.querySelector('[data-tab-id="t1"]')).toBeTruthy());
    await settle();
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('AC4: a restored custom query waits for its Connection to be known, then runs once', async () => {
    let answer: (conns: typeof connections) => void = () => {};
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({ documents: [], durationMs: 0, hasMore: false }));
    installAtelierMock({
      tabs: {
        list: async () => [makeCollectionTab({ state: customState() })],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: {
        list: (() => new Promise((res) => { answer = res; })) as unknown as IpcApi['conn']['list'],
      },
      query: { find: findSpy, count: async () => ({ count: 0 }) },
    });
    mountWorkspace();

    // The tabs have landed; the Connections have not.
    await settle();
    expect(findSpy).not.toHaveBeenCalled();

    await act(async () => { answer(connections); });
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    expect(findSpy.mock.calls[0]?.[0]?.filter).toBe(CUSTOM);
  });

  it('AC4: a restored tab that was not in front stays lazy when it is shown', async () => {
    const { findSpy, container } = mountRestored([
      makeCollectionTab({ id: 't1', isActive: true, position: 0, state: customState('{"a":1}') }),
      makeCollectionTab({ id: 't2', collection: 'orders', isActive: false, position: 1, state: customState() }),
    ]);
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    expect(findSpy.mock.calls[0]?.[0]?.filter).toBe('{"a":1}');

    fireEvent.click(container.querySelector('[data-tab-id="t2"]') as Element);
    await waitFor(() => expect((screen.getByTestId('query-bar-input') as HTMLTextAreaElement).value).toBe(CUSTOM));
    await settle();

    expect(findSpy).toHaveBeenCalledTimes(1);
    // It has not run yet: it must say so rather than claim the query matched nothing.
    expect(container.textContent).toContain('Run the query to see results');
    expect(container.textContent).not.toContain('No matching documents');
  });

  it('AC4b: editing a loaded non-default query down to default does not trigger a silent auto-run', async () => {
    const { findSpy, container } = mountRestored([
      makeCollectionTab({ id: 't1', isActive: true, position: 0, state: customState('{"a":1}') }),
      // W13 — the Filter drawer is a view of `queryRaw` (§5): seeding it here
      // is what makes the drawer render the "status" row this test removes.
      makeCollectionTab({ id: 't2', collection: 'orders', isActive: false, position: 1, state: customState() }),
    ]);
    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));
    fireEvent.click(container.querySelector('[data-tab-id="t2"]') as Element);

    // User deletes the loaded condition themselves — the filter collapses
    // to the default shape (no filter/sort/limit/projection), same shape a
    // brand-new tab would have. This must NOT be mistaken for "tab just
    // landed on Documents with nothing to show yet": the user is actively
    // editing, not opening the tab, so no background find should fire
    // behind their back.
    await screen.findByLabelText('Condition options 1');
    await removeCondition('1');

    await waitFor(() => {
      expect(container.querySelector('[aria-label="Condition options 1"]')).toBeNull();
    });
    await settle();
    expect(findSpy).toHaveBeenCalledTimes(1);
  });

  it('does not auto-run a tab opened directly into the Aggregation sub-view', async () => {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [],
      durationMs: 0,
      hasMore: false,
    }));

    installAtelierMock({
      tabs: {
        list: async () => [
          makeCollectionTab({
            state: { ...makeCollectionTab().state, activeView: 'aggregation' },
          }),
        ],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: async () => connections },
      query: { find: findSpy, count: async () => ({ count: 0 }) },
    });

    mountWorkspace();

    // Aggregation's own run button, not the Documents "query-run-btn".
    await waitFor(() => expect(screen.queryByTestId('query-run-btn')).toBeNull());
    await new Promise((r) => setTimeout(r, 50));
    expect(findSpy).not.toHaveBeenCalled();
  });

  it('AC5: the Run button still works on demand after the auto-run settles', async () => {
    const findSpy = vi.fn<IpcApi['query']['find']>(async () => ({
      documents: [{ _id: { $oid: 'abc123abc123abc123abc123' }, name: 'Alice' }],
      durationMs: 12,
      hasMore: false,
    }));

    installAtelierMock({
      tabs: {
        list: async () => [makeCollectionTab()],
        setActive: async (id) => ({ id }),
        update: async () => makeCollectionTab(),
      },
      conn: { list: async () => connections },
      query: { find: findSpy, count: async () => ({ count: 1 }) },
    });

    mountWorkspace();

    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(1));

    const runBtn = await screen.findByTestId('query-run-btn');
    fireEvent.click(runBtn);

    await waitFor(() => expect(findSpy).toHaveBeenCalledTimes(2));
  });
});
