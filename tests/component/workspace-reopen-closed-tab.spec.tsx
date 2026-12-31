import { describe, it, expect, afterEach, vi } from 'vitest';
import { notifications } from '@mantine/notifications';
import { renderHook, act, waitFor, screen, fireEvent } from '../helpers/render';
import { useWorkspaceTabs } from '../../src/state/workspaceTabs';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { DEFAULT_COLLECTION_TAB_STATE } from '@shared/defaults';
import type { IpcApi } from '@shared/ipc';
import type { CollectionTab, ScriptTab, WorkspaceTab } from '@shared/types';

const now = '2026-04-21T12:00:00.000Z';

function scriptTab(id: string, source: string, over: Partial<ScriptTab> = {}): ScriptTab {
  return {
    id,
    kind: 'script',
    connectionId: 'c1',
    dbName: '',
    collection: '',
    position: 0,
    isActive: true,
    openedAt: now,
    pinned: false,
    state: { title: 'Script 1', source, maxTimeMs: 60_000, lastResult: { valueJson: '1', printBuffer: '', durationMs: 1 } },
    ...over,
  };
}

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

/** A tab store that behaves like main: list, close and openScript share one array. */
function installStore(
  initial: WorkspaceTab[],
  extra?: (rows: () => WorkspaceTab[]) => Partial<IpcApi['tabs']>,
) {
  let rows = initial;
  let n = 100;
  const fail: { list: boolean; listGate: Promise<void> | null } = { list: false, listGate: null };
  const openScript = vi.fn<IpcApi['tabs']['openScript']>(async (input) => {
    const tab = scriptTab(`t${++n}`, '', {
      connectionId: input.connectionId,
      state: { title: 'Script', source: '', maxTimeMs: 60_000, ...input.initialState },
    });
    rows = [...rows, tab];
    return tab;
  });
  installAtelierMock({
    tabs: {
      list: async () => {
        if (fail.list) throw new Error('list failed');
        if (fail.listGate) await fail.listGate;
        return rows;
      },
      close: async (id: string) => {
        rows = rows.filter((t) => t.id !== id);
        return { newActiveId: null };
      },
      openScript,
      ...extra?.(() => rows),
    },
  });
  return { openScript, rows: () => rows, fail };
}

async function mountHook() {
  const hook = renderHook(() => useWorkspaceTabs());
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

const live = () => true;

describe('useWorkspaceTabs — closed tabs (W01 §14.8)', () => {
  it('reopens a closed script tab with its source and title, and without its last run', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    expect(result.current.closedCount).toBe(0);

    await act(() => result.current.close('t1'));
    expect(result.current.closedCount).toBe(1);

    let reopened = false;
    await act(async () => {
      reopened = await result.current.reopenClosed(live);
    });
    expect(reopened).toBe(true);
    expect(openScript).toHaveBeenCalledTimes(1);
    const seed = openScript.mock.calls[0]![0].initialState!;
    expect(seed.source).toBe('db.orders.find()');
    expect(seed.title).toBe('Script 1');
    expect(seed.lastResult).toBeUndefined();
    expect(result.current.closedCount).toBe(0);
  });

  it('reopens a script with its link to its Saved Script and its unsaved changes', async () => {
    const stored = { name: 'Nightly', source: '1' };
    const { openScript } = installStore([scriptTab('t1', '', { state: { title: 'Nightly', source: '2', savedId: 's1', stored } })]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    await act(async () => {
      await result.current.reopenClosed(live);
    });
    // Inside the state: a `savedId` beside it would load the stored text over the edit.
    expect(openScript.mock.calls[0]![0]).toMatchObject({ initialState: { source: '2', savedId: 's1', stored } });
    expect(openScript.mock.calls[0]![0]).not.toHaveProperty('savedId');
  });

  it('reopens a closed collection tab with its saved state seeded at creation, not patched afterwards', async () => {
    const saved = { queryRaw: '{ "status": "open" }', pageSize: 100 };
    const coll: CollectionTab = {
      id: 't1',
      kind: 'collection',
      connectionId: 'c1',
      dbName: 'd',
      collection: 'orders',
      position: 0,
      isActive: true,
      openedAt: now,
      pinned: false,
      state: { ...DEFAULT_COLLECTION_TAB_STATE, ...saved },
    };
    const openCollection = vi.fn<IpcApi['tabs']['openCollection']>();
    installStore([coll], (rows) => ({
      openCollection: async (input) => {
        void openCollection(input);
        // Like main: the new row carries the seed, and the renderer never
        // gets to render between the open and the end of the reopen.
        const tab: CollectionTab = { ...coll, id: 't2', state: { ...coll.state, ...input.initialState } };
        rows().push(tab);
        return tab;
      },
    }));
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));

    await act(async () => {
      await result.current.reopenClosed(live);
    });
    expect(openCollection).toHaveBeenCalledTimes(1);
    const call = openCollection.mock.calls[0]![0];
    expect(call.reuseExisting).toBe(false);
    expect(call.initialState).toMatchObject(saved);
    await waitFor(() =>
      expect(result.current.tabs.find((t) => t.id === 't2')?.kind === 'collection').toBe(true),
    );
  });

  it('reopens newest first and says false when nothing is left', async () => {
    const { openScript } = installStore([scriptTab('t1', 'one'), scriptTab('t2', 'two', { isActive: false })]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    await act(() => result.current.close('t2'));

    await act(async () => void (await result.current.reopenClosed(live)));
    expect(openScript.mock.calls[0]![0].initialState!.source).toBe('two');
    await act(async () => void (await result.current.reopenClosed(live)));
    expect(openScript.mock.calls[1]![0].initialState!.source).toBe('one');
    let again = true;
    await act(async () => {
      again = await result.current.reopenClosed(live);
    });
    expect(again).toBe(false);
  });

  it('skips a tab whose Connection is gone', async () => {
    const { openScript } = installStore([
      scriptTab('t1', 'kept'),
      scriptTab('t2', 'gone', { connectionId: 'c-removed', isActive: false }),
    ]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    await act(() => result.current.close('t2'));

    await act(async () => void (await result.current.reopenClosed((id) => id === 'c1')));
    expect(openScript).toHaveBeenCalledTimes(1);
    expect(openScript.mock.calls[0]![0].initialState!.source).toBe('kept');
  });

  it('offers Undo in a toast for a script holding source, and Undo reopens it once', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(openScript).toHaveBeenCalledTimes(1));
    expect(openScript.mock.calls[0]![0].initialState!.source).toBe('db.orders.find()');
    // It left the reopen list: ⌘⇧T does not bring it back a second time.
    await waitFor(() => expect(result.current.closedCount).toBe(0));
  });

  it('shows no Undo toast for a blank script', async () => {
    installStore([scriptTab('t1', '   \n')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(result.current.closedCount).toBe(1);
  });

  it('keeps the entry when the reopen fails, so a retry still finds the source', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    openScript.mockRejectedValueOnce(new Error('main is busy'));

    await act(async () => {
      await expect(result.current.reopenClosed(live)).rejects.toThrow('main is busy');
    });
    expect(result.current.closedCount).toBe(1);

    let again = false;
    await act(async () => {
      again = await result.current.reopenClosed(live);
    });
    expect(again).toBe(true);
    expect(result.current.closedCount).toBe(0);
  });

  it('keeps the entry when Undo fails to reopen, and says so', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    openScript.mockRejectedValueOnce(new Error('main is busy'));

    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    expect(await screen.findByText(/main is busy/)).toBeTruthy();
    expect(result.current.closedCount).toBe(1);
  });

  it('a second reopen while one is in flight does not open the tab twice', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));

    await act(async () => {
      await Promise.all([result.current.reopenClosed(live), result.current.reopenClosed(live)]);
    });
    expect(openScript).toHaveBeenCalledTimes(1);
  });

  it('Undo after ⌘⇧T already reopened the tab does nothing', async () => {
    const { openScript } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    await act(() => result.current.close('t1'));
    const undo = await screen.findByRole('button', { name: 'Undo' });
    await act(async () => void (await result.current.reopenClosed(live)));

    fireEvent.click(undo);
    await act(async () => {});
    expect(openScript).toHaveBeenCalledTimes(1);
  });

  it('records the tab as soon as main has closed it, not after the refresh that follows', async () => {
    const { fail } = installStore([scriptTab('t1', 'db.orders.find()')]);
    const { result } = await mountHook();
    let release!: () => void;
    fail.listGate = new Promise<void>((r) => {
      release = r;
    });
    let closing!: Promise<void>;
    act(() => {
      closing = result.current.close('t1');
    });
    await waitFor(() => expect(result.current.closedCount).toBe(1));
    release();
    await act(() => closing);
  });

  it('a disconnect that closes a Connection’s tabs lets ⌘⇧T bring the scripts back', async () => {
    const { openScript } = installStore([
      scriptTab('t1', 'db.a.find()'),
      scriptTab('t2', 'db.b.find()', { isActive: false }),
      scriptTab('t3', 'other', { isActive: false, connectionId: 'c2' }),
    ]);
    const { result } = await mountHook();
    await act(() => result.current.closeForConnection('c1'));
    expect(result.current.closedCount).toBe(2);

    await act(async () => void (await result.current.reopenClosed(live)));
    await act(async () => void (await result.current.reopenClosed(live)));
    const sources = openScript.mock.calls.map((c) => c[0].initialState!.source).sort((a, b) => a!.localeCompare(b!));
    expect(sources).toEqual(['db.a.find()', 'db.b.find()']);
  });

  it('does not record a tab whose close failed', async () => {
    installStore([scriptTab('t1', 'x')]);
    const { result } = await mountHook();
    (window.atelier!.tabs as { close: unknown }).close = vi.fn(async () => {
      throw new Error('nope');
    });
    await act(() => result.current.closeForConnection('c1'));
    expect(result.current.closedCount).toBe(0);
  });
});
