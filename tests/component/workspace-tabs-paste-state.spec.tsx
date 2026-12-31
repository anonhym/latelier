import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CollectionTab } from '@shared/types';
import type { IpcApi } from '@shared/ipc';
import { act, renderHook, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { checkCrossConnectionPaste } from '../../src/pages/Workspace/crossPaste';
import { settleReferenceDiscovery } from '../../src/pages/Workspace/referenceDiscovery';
import { latestPaste } from '../../src/state/pasteClock';
import { getPasteWarning, showPasteWarning } from '../../src/state/pasteWarning';
import {
  armDiscovery,
  getReferenceSuggestion,
  showSuggestion,
  takePendingDiscovery,
} from '../../src/state/referenceDiscovery';
import { useWorkspaceTabs } from '../../src/state/workspaceTabs';
import { recordCopyOrigin } from '../../src/utils/copyOrigin';

const ID = '507f1f77bcf86cd799439011';
const FROM = { connectionId: 'conn-a', dbName: 'shop', collection: 'orders' };
const PENDING = { origin: { dbName: 'app', collection: 'orders', field: 'userId' }, seq: 1, values: [ID] };
const SUGGESTION = {
  pair: {
    source: { dbName: 'app', collection: 'orders', field: 'userId' },
    target: { dbName: 'app', collection: 'users', field: '_id' },
  },
  key: 'k',
  seq: 1,
  connectionId: 'c1',
  family: null,
};

function tab(id: string, collection: string): CollectionTab {
  return {
    id,
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'app',
    collection,
    position: 0,
    isActive: false,
    openedAt: '2026-04-21T12:00:00.000Z',
    pinned: false,
    state: {
      view: 'Tree',
      builder: { projection: [], sort: '', limit: '' },
      queryRaw: '{}',
      page: 0,
      pageSize: 50,
      activeBuilderTab: 'Builder',
    },
  };
}

/** Main's tabs, kept as main keeps them: a close removes the row, and closing one that is gone fails. */
async function mount(initial: CollectionTab[], prefsGet: (key: string) => Promise<unknown> = async () => null) {
  const main = { tabs: initial };
  installAtelierMock({
    tabs: {
      list: async () => [...main.tabs],
      close: async (id: string) => {
        if (!main.tabs.some((t) => t.id === id)) throw Object.assign(new Error('gone'), { code: 'NOT_FOUND' });
        main.tabs = main.tabs.filter((t) => t.id !== id);
        return { newActiveId: null };
      },
      openCollection: (async ({ collection }: { collection: string }) => {
        const opened = tab(`new-${collection}`, collection);
        main.tabs = [...main.tabs, opened];
        return opened;
      }) as unknown as IpcApi['tabs']['openCollection'],
      collectionRenamed: (async ({ oldCollection }: { oldCollection: string }) => {
        main.tabs = main.tabs.filter((t) => t.collection !== oldCollection);
        return { retargeted: false, closed: true };
      }) as unknown as IpcApi['tabs']['collectionRenamed'],
    },
    prefs: { get: prefsGet, set: async (_k: string, v: unknown) => v } as unknown as IpcApi['prefs'],
    refs: { list: (async () => []) as unknown as IpcApi['refs']['list'] },
  });
  const { result } = renderHook(() => useWorkspaceTabs());
  await waitFor(() => expect(result.current.tabs).toHaveLength(initial.length));
  return { main, hook: result };
}

function fill(id: string) {
  showPasteWarning(id, 'filter', FROM);
  armDiscovery(id, PENDING);
  showSuggestion(id, SUGGESTION);
}

function expectEmpty(id: string) {
  expect(getPasteWarning(id)).toBeUndefined();
  expect(getReferenceSuggestion(id)).toBeUndefined();
  expect(takePendingDiscovery(id, latestPaste())).toBeUndefined();
}

function expectFull(id: string) {
  expect(getPasteWarning(id)).toBeDefined();
  expect(getReferenceSuggestion(id)).toBeDefined();
  expect(takePendingDiscovery(id, latestPaste())).toEqual(PENDING);
}

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('a closed tab leaves no paste state behind', () => {
  it('closing one tab clears its own, and only its own', async () => {
    const { hook } = await mount([tab('t1', 'users'), tab('t2', 'orders')]);
    act(() => {
      fill('t1');
      fill('t2');
    });
    await act(async () => hook.current.close('t1'));
    expectEmpty('t1');
    expectFull('t2');
  });

  it('dropping the Collection', async () => {
    const { hook } = await mount([tab('t1', 'users')]);
    act(() => fill('t1'));
    await act(async () => hook.current.closeForNamespace({ connectionId: 'c1', dbName: 'app', collection: 'users' }));
    expectEmpty('t1');
  });

  it('disconnecting', async () => {
    const { hook } = await mount([tab('t1', 'users')]);
    act(() => fill('t1'));
    await act(async () => hook.current.closeForConnection('c1'));
    expectEmpty('t1');
  });

  it('deleting the Connection, which takes the tab in main before the renderer asks', async () => {
    const { main, hook } = await mount([tab('t1', 'users')]);
    act(() => fill('t1'));
    main.tabs = [];
    await act(async () => hook.current.closeForConnection('c1'));
    expectEmpty('t1');
  });

  it('a rename that lands on another open tab', async () => {
    const { hook } = await mount([tab('t1', 'users'), tab('t2', 'people')]);
    act(() => fill('t1'));
    await act(async () =>
      hook.current.retargetCollection({ connectionId: 'c1', dbName: 'app', collection: 'users', newCollection: 'people' }),
    );
    expectEmpty('t1');
  });

  it('a preview tab replaced by the next preview', async () => {
    const { hook } = await mount([]);
    const open = (collection: string) =>
      act(async () => void (await hook.current.openCollection({ connectionId: 'c1', dbName: 'app', collection, preview: true })));
    await open('users');
    act(() => fill('new-users'));
    await open('orders');
    expect(hook.current.tabs.map((t) => t.id)).toEqual(['new-orders']);
    expectEmpty('new-users');
  });
});

describe('what arrives after the tab closed is dropped', () => {
  it('a warning whose preference read answers late', async () => {
    let answer!: (value: unknown) => void;
    const { hook } = await mount([tab('t1', 'users')], (key) =>
      key === 'warnings.crossConnectionPaste' ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(null),
    );
    recordCopyOrigin({ ...FROM, fieldPath: 'userId' }, ID);
    checkCrossConnectionPaste({ tabId: 't1', connectionId: 'c1', surface: 'filter' }, ID);
    await act(async () => hook.current.close('t1'));
    await act(async () => answer(null));
    expect(getPasteWarning('t1')).toBeUndefined();
  });

  it('a suggestion whose settings answer late, and a paste in the closing tab', async () => {
    let answer!: (value: unknown) => void;
    const { hook } = await mount([tab('t1', 'users')], (key) =>
      key === 'refs.discovery.never' ? new Promise((resolve) => (answer = resolve)) : Promise.resolve(null),
    );
    armDiscovery('t1', PENDING);
    const settled = settleReferenceDiscovery(
      { tabId: 't1', connectionId: 'c1', dbName: 'app', collection: 'users' },
      [{ _id: { $oid: ID } }],
      latestPaste(),
    );
    await act(async () => hook.current.close('t1'));
    await act(async () => {
      answer(null);
      await settled;
    });
    expect(getReferenceSuggestion('t1')).toBeUndefined();
    armDiscovery('t1', PENDING);
    expect(takePendingDiscovery('t1', latestPaste())).toBeUndefined();
  });
});
