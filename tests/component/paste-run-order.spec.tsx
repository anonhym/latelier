import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AggregationTabState, CollectionTabState } from '@shared/types';
import type { IpcApi } from '@shared/ipc';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import { act, fireEvent, render, renderHook, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { AggregationTab } from '../../src/pages/Workspace/Aggregation/AggregationTab';
import { checkCrossConnectionPaste } from '../../src/pages/Workspace/crossPaste';
import { useQueryRunner, type RunnerTarget } from '../../src/pages/Workspace/useQueryRunner';
import { getPasteWarning } from '../../src/state/pasteWarning';
import { getReferenceSuggestion } from '../../src/state/referenceDiscovery';
import { recordCopyOrigin } from '../../src/utils/copyOrigin';

const ID = '507f1f77bcf86cd799439011';
const HIT = [{ _id: { $oid: ID } }];

type Find = IpcApi['query']['find'];
type FindResult = Awaited<ReturnType<Find>>;

const found = (documents: unknown[]): FindResult => ({ documents, durationMs: 1, hasMore: false }) as FindResult;

/** Calls that answer when the test says so, in the order they were made. */
function deferred<T>() {
  const answers: Array<(value: T) => void> = [];
  return { call: () => new Promise<T>((resolve) => answers.push(resolve)), answers };
}

function target(state: Partial<CollectionTabState> = {}): RunnerTarget {
  return {
    id: 't1',
    connectionId: 'conn-b',
    dbName: 'app',
    collection: 'users',
    state: {
      view: 'Tree',
      builder: { projection: [], sort: '', limit: '' },
      queryRaw: '{}',
      page: 0,
      pageSize: 50,
      activeBuilderTab: 'Builder',
      ...state,
    },
  };
}

/** A copy made on `connectionId` from orders.userId, pasted into the Filter Bar of the tab on conn-b. */
function pasteFrom(connectionId: string) {
  recordCopyOrigin({ connectionId, dbName: 'app', collection: 'orders', fieldPath: 'userId' }, ID);
  checkCrossConnectionPaste(
    { tabId: 't1', connectionId: 'conn-b', surface: 'filter', dbName: 'app', collection: 'users' },
    ID,
  );
}

function mountRunner(opts: { find: Find; count?: number | (() => Promise<{ count: number }>); prefsGet?: () => Promise<unknown>; state?: Partial<CollectionTabState> }) {
  installAtelierMock({
    query: { find: opts.find, count: typeof opts.count === 'function' ? opts.count : async () => ({ count: Number(opts.count ?? 1) }) },
    prefs: { get: opts.prefsGet ?? (async () => null), set: async (_k: string, v: unknown) => v } as unknown as IpcApi['prefs'],
    refs: { list: (async () => []) as unknown as IpcApi['refs']['list'] },
  });
  return renderHook(() =>
    useQueryRunner({ active: target(opts.state), patchCollectionState: vi.fn(), loadingDelayMs: 0 }),
  ).result;
}

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('a paste while a find is in flight', () => {
  it.each([
    ['documents', HIT],
    ['no documents', []],
  ])('keeps its warning as it was when that Run returns %s, and the next Run settles it', async (_name, documents) => {
    const find = deferred<FindResult>();
    const runner = mountRunner({ find: find.call });
    let first!: Promise<void>;
    act(() => void (first = runner.current.run()));
    await act(async () => pasteFrom('conn-a'));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: false });

    await act(async () => {
      find.answers[0]!(found(documents));
      await first;
    });
    expect(getPasteWarning('t1')).toMatchObject({ surface: 'filter', emphasised: false });

    await act(async () => {
      const next = runner.current.run();
      find.answers[1]!(found(HIT));
      await next;
    });
    expect(getPasteWarning('t1')).toBeUndefined();
  });

  it('keeps its pending discovery for the next Run', async () => {
    const find = deferred<FindResult>();
    const runner = mountRunner({ find: find.call });
    let first!: Promise<void>;
    act(() => void (first = runner.current.run()));
    act(() => pasteFrom('conn-b'));
    await act(async () => {
      find.answers[0]!(found(HIT));
      await first;
    });
    expect(getReferenceSuggestion('t1')).toBeUndefined();

    await act(async () => {
      const next = runner.current.run();
      find.answers[1]!(found(HIT));
      await next;
    });
    await waitFor(() => expect(getReferenceSuggestion('t1')).toBeDefined());
  });

  it('is not settled by the follow-up that moves to the last page: it runs the older query', async () => {
    const find = deferred<FindResult>();
    const runner = mountRunner({ find: find.call, count: 60, state: { page: 5 } });
    let first!: Promise<void>;
    act(() => void (first = runner.current.run()));
    await act(async () => pasteFrom('conn-a'));
    await act(async () => {
      find.answers[0]!(found([]));
      await first;
    });
    await waitFor(() => expect(find.answers).toHaveLength(2));
    await act(async () => find.answers[1]!(found(HIT)));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: false });
  });
});

describe('a paste just before a Run', () => {
  it('is settled by that Run even when the preference answers after it started', async () => {
    const find = deferred<FindResult>();
    const pref = deferred<unknown>();
    const runner = mountRunner({ find: find.call, prefsGet: pref.call });
    pasteFrom('conn-a');
    let run!: Promise<void>;
    act(() => void (run = runner.current.run()));
    await act(async () => pref.answers[0]!(null));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: false });
    await act(async () => {
      find.answers[0]!(found([]));
      await run;
    });
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: true });
  });
});

describe('a paste followed by a page change that lands past the end', () => {
  /** The query the last run answered is not the one with the paste in it, so the pager is what runs it. */
  const paged = { page: 0, lastRunQueryKey: 'the query before the paste' };

  it('is settled by the page that has the results, not by the empty one before it', async () => {
    const find = deferred<FindResult>();
    const runner = mountRunner({ find: find.call, count: 1, state: paged });
    await act(async () => pasteFrom('conn-a'));
    act(() => void runner.current.run({ page: 1 }));
    await act(async () => find.answers[0]!(found([])));
    await waitFor(() => expect(find.answers).toHaveLength(2));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: false });
    await act(async () => find.answers[1]!(found(HIT)));
    expect(getPasteWarning('t1')).toBeUndefined();
  });

  it('is still looked for in the page that has the results', async () => {
    const find = deferred<FindResult>();
    const runner = mountRunner({ find: find.call, count: 1, state: paged });
    act(() => pasteFrom('conn-b'));
    act(() => void runner.current.run({ page: 1 }));
    await act(async () => find.answers[0]!(found([])));
    await waitFor(() => expect(find.answers).toHaveLength(2));
    await act(async () => find.answers[1]!(found(HIT)));
    await waitFor(() => expect(getReferenceSuggestion('t1')).toBeDefined());
  });

  it.each([
    ['the count says the page is in range', async () => ({ count: 500 })],
    ['the count fails', async () => Promise.reject(new Error('no count'))],
  ])('is settled by the empty page when no other follows: %s', async (_name, count) => {
    const runner = mountRunner({ find: async () => found([]), count, state: paged });
    await act(async () => pasteFrom('conn-a'));
    await act(async () => runner.current.run({ page: 1 }));
    await waitFor(() => expect(getPasteWarning('t1')).toMatchObject({ emphasised: true }));
  });
});

describe('a paste while an aggregation is in flight', () => {
  it('keeps its warning until the next Run', async () => {
    type AggResult = Awaited<ReturnType<IpcApi['agg']['run']>>;
    const agg = deferred<AggResult>();
    const answer = { rows: [], durationMs: 1, stageCounts: {}, stageSamples: {}, hasMore: false } as unknown as AggResult;
    installAtelierMock({
      agg: { run: agg.call, cancel: async () => undefined },
      prefs: { get: async () => null } as unknown as IpcApi['prefs'],
    });
    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    };
    render(
      <AggregationTab
        connectionId="conn-b"
        dbName="app"
        collection="users"
        state={state}
        darkMode={false}
        sourceCount={1}
        onPatch={vi.fn()}
        tabId="t1"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(agg.answers).toHaveLength(1));
    await act(async () => pasteFrom('conn-a'));
    await act(async () => agg.answers[0]!(answer));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: false });

    fireEvent.click(await screen.findByRole('button', { name: 'Run' }));
    await waitFor(() => expect(agg.answers).toHaveLength(2));
    await act(async () => agg.answers[1]!(answer));
    expect(getPasteWarning('t1')).toMatchObject({ emphasised: true });
  });
});
