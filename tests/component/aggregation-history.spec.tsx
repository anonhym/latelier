// W10 §1 (Aggregation tab usage) and X30 §9: the Aggregation view's History.
// Every row loads and none runs; Load is undoable and never leaks across tabs.
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { notifications } from '@mantine/notifications';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { callRow } from '../helpers/agentProposalFixture';
import { AggregationTab } from '../../src/pages/Workspace/Aggregation/AggregationTab';
import { takeAgentsPageRequest } from '../../src/features/agents/agentsNav';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import type { IpcApi } from '@shared/ipc';
import type { AgentCallRow, AggregationTabState, AggResult, AggStagePreview, RecentQuery, SavedQuery, Stage } from '@shared/types';

vi.mock('../../src/components/ScriptEditor', () => ({
  ScriptEditor: ({ value, onChange, testId }: import('../../src/components/ScriptEditor').ScriptEditorProps) => (
    <input data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  takeAgentsPageRequest();
  vi.restoreAllMocks();
  delete (navigator as { clipboard?: Clipboard }).clipboard;
});

const at = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
const stage = (id: number, op: string, body = '{}'): Stage => ({ id, op, body, enabled: true });

const mine = (id: string, minutesAgo: number, stages: Stage[]): RecentQuery => ({
  id,
  connectionId: 'c1',
  dbName: 'shop',
  collection: 'orders',
  kind: 'aggregation',
  payload: { kind: 'aggregation', stages },
  ranAt: at(minutesAgo),
  durationMs: 12,
  resultCount: 3,
});

const agent = (id: string, minutesAgo: number, pipeline: unknown, over: Partial<AgentCallRow> = {}) =>
  callRow({
    id,
    ts: at(minutesAgo),
    connectionId: 'c1',
    database: 'shop',
    collection: 'orders',
    tool: 'aggregate',
    request: JSON.stringify({ pipeline }),
    ...over,
  });

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const ranOk: AggResult = { rows: [{ from: 'run' }], durationMs: 1, stageCounts: {}, stageSamples: {}, hasMore: false };

/** Two tabs sharing the one AggregationTab, each patch landing on the active tab, as in the workspace. */
function mount({
  a = {},
  runs = [],
  calls = [],
  agg = {},
  saved = {},
}: {
  a?: Partial<AggregationTabState>;
  runs?: RecentQuery[];
  calls?: AgentCallRow[];
  agg?: Partial<IpcApi['agg']>;
  saved?: Partial<IpcApi['saved']>;
} = {}) {
  let stored = runs;
  const run = vi.fn<IpcApi['agg']['run']>(async () => ranOk);
  const list = vi.fn<IpcApi['recent']['list']>(async () => stored);
  const clear = vi.fn<IpcApi['recent']['clear']>(async (f) => {
    const before = stored.length;
    stored = f.id ? stored.filter((r) => r.id !== f.id) : [];
    return { deleted: before - stored.length };
  });
  const update = vi.fn();
  const listCalls = vi.fn<IpcApi['agentAccess']['listCalls']>(async (q) => calls.filter((c) => c.tool === q.tool));
  installAtelierMock({
    agg: { run, ...agg },
    recent: { list, clear },
    saved: { update, ...saved },
    agentAccess: { listCalls },
  });
  const live: { tabs: Record<'a' | 'b', AggregationTabState>; go: (t: 'a' | 'b') => void; leaveView: () => void } = {
    tabs: {
      a: { ...DEFAULT_AGGREGATION_TAB_STATE, ...a },
      b: { ...DEFAULT_AGGREGATION_TAB_STATE, stages: [stage(1, '$count', '"n"')] },
    },
    go: () => undefined,
    leaveView: () => undefined,
  };
  function Host() {
    const [tabs, setTabs] = React.useState(live.tabs);
    const [active, setActive] = React.useState<'a' | 'b'>('a');
    const [shown, setShown] = React.useState(true);
    React.useEffect(() => {
      live.tabs = tabs;
      live.go = setActive;
      live.leaveView = () => setShown(false);
    }, [tabs]);
    if (!shown) return null;
    return (
      <AggregationTab
        connectionId="c1"
        dbName="shop"
        collection={active === 'a' ? 'orders' : 'users'}
        tabId={active}
        state={tabs[active]}
        darkMode={false}
        sourceCount={1}
        onPatch={(p) => setTabs((prev) => ({ ...prev, [active]: { ...prev[active], ...p } }))}
      />
    );
  }
  render(<Host />);
  return { live, run, list, clear, update, listCalls, ops: () => live.tabs.a.stages.map((s) => s.op) };
}

const runButton = () => within(screen.getByTestId('pipeline-bar')).getByRole('button', { name: /^Run/ });
const historyButton = () => screen.getByRole('button', { name: 'History' });
const search = () => screen.findByRole('textbox', { name: 'Search recent pipelines' });
const searchGone = () => waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search recent pipelines' })).toBeNull());
const rowsShown = () =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="recent-row"], [data-testid="recent-agent-row"]')].map((el) => el.dataset.callId ?? 'mine');

async function open() {
  fireEvent.click(historyButton());
  await search();
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
}
const load = async (name: RegExp) => fireEvent.click(await screen.findByRole('button', { name }));
const undo = async () => fireEvent.click(await screen.findByRole('button', { name: 'Undo' }));

const MATCH = [stage(1, '$match', '{"a":1}'), stage(2, '$limit', '5')];

describe('Aggregation history: the list', () => {
  it('merges the user\'s pipelines with the Agents\' aggregations by time, reading nothing else', async () => {
    const m = mount({ runs: [mine('r1', 10, MATCH)], calls: [agent('k1', 5, [{ $sort: { b: 1 } }]), agent('k2', 20, [{ $limit: 1 }])] });
    await open();
    await waitFor(() => expect(rowsShown()).toEqual(['k1', 'mine', 'k2']));
    expect(m.list).toHaveBeenCalledWith({ connectionId: 'c1', dbName: 'shop', collection: 'orders', kind: 'aggregation' });
    expect(m.listCalls.mock.calls.map(([q]) => q.tool)).toEqual(['aggregate']);
    expect(screen.queryByRole('tab', { name: 'Saved' })).toBeNull();
  });

  it('filters, and words its empty state for pipelines', async () => {
    mount({ runs: [mine('r1', 10, MATCH)] });
    await open();
    expect(rowsShown()).toEqual(['mine']);
    fireEvent.click(screen.getByRole('radio', { name: 'Agents' }));
    expect(rowsShown()).toEqual([]);
    expect(screen.getByText('No Agent has run an aggregation on orders.')).toBeTruthy();
  });

  it('offers Copy only on refused, cut and write-stage calls, and no row offers Run', async () => {
    mount({
      runs: [mine('r1', 1, MATCH)],
      calls: [
        agent('refused', 5, [{ $limit: 1 }], { outcome: 'STAGE_NOT_ALLOWED', docCount: undefined }),
        agent('cut', 6, [{ $limit: 1 }], { requestTruncated: true }),
        agent('write', 7, [{ $out: 'copy' }]),
      ],
    });
    await open();
    const agents = await screen.findAllByTestId('recent-agent-row');
    expect(agents).toHaveLength(3);
    for (const row of agents) {
      expect(within(row).queryByRole('button', { name: /^Load / })).toBeNull();
      expect(within(row).getByRole('button', { name: "Copy the Agent's request to the clipboard" })).toBeTruthy();
    }
    expect(within(screen.getByTestId('recent-row')).getByRole('button', { name: 'Load $match {"a":1} $limit 5 into the editor' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /in this tab$/ })).toBeNull();
  });

  it('copies a pipeline as an EJSON array', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    mount({ runs: [mine('r1', 1, MATCH)] });
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Copy pipeline to the clipboard' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(JSON.parse(writeText.mock.calls[0]![0])).toHaveLength(2);
  });

  it('Clear and Delete reach pipelines only, say so, and leave the popover open', async () => {
    const m = mount({ runs: [mine('r1', 1, MATCH), mine('r2', 2, MATCH), mine('r3', 3, [stage(1, '$limit', '1')])] });
    await open();
    fireEvent.click(await screen.findByRole('button', { name: /^Delete \$match .* from recent history$/ }));
    expect(await screen.findByText('Delete these 2 runs?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.clear).toHaveBeenCalledTimes(2));
    const scope = { connectionId: 'c1', dbName: 'shop', collection: 'orders', kind: 'aggregation' };
    expect(m.clear.mock.calls.map(([f]) => f)).toEqual([{ id: 'r1', ...scope }, { id: 'r2', ...scope }]);

    const clearButton = await screen.findByRole('button', { name: 'Clear recent pipeline history for orders' });
    await waitFor(() => expect((clearButton as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(clearButton);
    expect(await screen.findByText(/Find history and saved pipelines are not affected\./)).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Clear history' }));
    await waitFor(() => expect(m.clear).toHaveBeenLastCalledWith(scope));
    expect(await search()).toBeTruthy();
  });

  it('links an Agent row to its session, and the footer to All activity', async () => {
    mount({ calls: [agent('k1', 5, [{ $limit: 1 }], { sessionId: 's9' })] });
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'Open the session of this aggregate call' }));
    expect(takeAgentsPageRequest()).toMatchObject({ kind: 'session', sessionId: 's9' });
    await searchGone();
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'All Agent activity on orders' }));
    expect(takeAgentsPageRequest()).toEqual({ kind: 'activity', connectionId: 'c1', database: 'shop', collection: 'orders' });
  });

  it('Escape closes it and goes no further', async () => {
    mount();
    await open();
    const seen = vi.fn();
    window.addEventListener('keydown', seen);
    fireEvent.keyDown(await search(), { key: 'Escape' });
    window.removeEventListener('keydown', seen);
    await searchGone();
    expect(seen).not.toHaveBeenCalled();
  });
});

describe('Aggregation history: Load', () => {
  const savedTab: Partial<AggregationTabState> = {
    stages: [stage(1, '$sort', '{"z":1}')],
    activeStageId: 1,
    name: 'Monthly',
    savedId: 's1',
    dirty: false,
    lastRun: { rows: [{ from: 'before' }], durationMs: 1, ranAt: at(1), stageCounts: { 1: 7 }, stageSamples: {} },
  };

  it('replaces a saved pipeline with an unsaved one, runs nothing, and Save then asks for a name', async () => {
    const m = mount({ a: savedTab, runs: [mine('r1', 1, MATCH)] });
    await open();
    await load(/^Load \$match/);
    await searchGone();
    expect(m.live.tabs.a).toMatchObject({ stages: MATCH, activeStageId: null, dirty: true });
    for (const key of ['name', 'savedId', 'lastRun', 'agentSeeded'] as const) expect(m.live.tabs.a[key]).toBeUndefined();
    expect(m.run).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save' }));
    expect(await screen.findByRole('dialog', { name: /save/i })).toBeTruthy();
    expect(m.update).not.toHaveBeenCalled();
  });

  it('Enter loads the highlighted row; an Agent\'s is marked as from an Agent', async () => {
    const m = mount({ calls: [agent('k1', 5, [{ $limit: 9 }])] });
    await open();
    await screen.findByTestId('recent-agent-row');
    fireEvent.keyDown(await search(), { key: 'Enter' });
    await waitFor(() => expect(m.ops()).toEqual(['$limit']));
    expect(m.live.tabs.a.agentSeeded).toBe(true);
    expect(m.run).not.toHaveBeenCalled();
    // Nothing was replaced, so there is nothing to undo.
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it.each(['metaKey', 'ctrlKey'])('%s+Enter in the search box runs the pipeline on screen, loads nothing and closes', async (mod) => {
    const m = mount({ a: savedTab, calls: [agent('k1', 5, [{ $limit: 9 }])] });
    await open();
    await screen.findByTestId('recent-agent-row');
    fireEvent.keyDown(await search(), { key: 'Enter', [mod]: true });
    await waitFor(() => expect(m.run).toHaveBeenCalledTimes(1));
    expect(m.run.mock.calls[0]![0].stages.map((s) => s.op)).toEqual(['$sort']);
    await searchGone();
    await waitFor(() => expect(m.live.tabs.a.lastRun?.rows).toEqual([{ from: 'run' }]));
    expect(m.ops()).toEqual(['$sort']);
    // It does not come back when the run ends.
    expect(screen.queryByRole('textbox', { name: 'Search recent pipelines' })).toBeNull();
  });

  it('Undo puts back exactly what was replaced', async () => {
    const m = mount({ a: { ...savedTab, multiOpen: true, openStageIds: [1] }, runs: [mine('r1', 1, MATCH)] });
    const before = m.live.tabs.a;
    await open();
    await load(/^Load \$match/);
    await waitFor(() => expect(m.ops()).toEqual(['$match', '$limit']));
    await undo();
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    expect(m.live.tabs.a).toEqual(before);
  });

  it('is single-level: a second Load replaces the first one\'s Undo', async () => {
    const m = mount({ a: savedTab, runs: [mine('r1', 1, MATCH), mine('r2', 2, [stage(1, '$skip', '1')])] });
    await open();
    await load(/^Load \$match/);
    await open();
    await load(/^Load \$skip/);
    await waitFor(() => expect(m.ops()).toEqual(['$skip']));
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1));
    await undo();
    await waitFor(() => expect(m.ops()).toEqual(['$match', '$limit']));
  });

  it('retires a removed stage\'s Undo, which would put the old stage in the loaded pipeline', async () => {
    mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, MATCH)] });
    await userEvent.click(screen.getByRole('button', { name: 'Actions for stage 1' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByRole('button', { name: 'Undo' });
    await open();
    await load(/^Load \$match/);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('drops a preview still in flight for the old pipeline\'s stage of the same id', async () => {
    const late = deferred<AggStagePreview>();
    mount({ a: savedTab, runs: [mine('r1', 1, MATCH)], agg: { previewUpToStage: () => late.promise } });
    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));
    await open();
    await load(/^Load \$match/);
    await searchGone();
    await act(async () => late.resolve({ stageId: 1, sample: [{ from: 'old-stage' }], count: 77 }));
    expect(screen.getByRole('group', { name: 'Stage 1: $match' }).textContent).not.toContain('77');
  });
});

describe('Aggregation history: tabs and runs', () => {
  it('a tab switch closes the popover, and coming back leaves it closed', async () => {
    const m = mount();
    await open();
    act(() => m.live.go('b'));
    await searchGone();
    act(() => m.live.go('a'));
    expect(historyButton().getAttribute('aria-expanded')).toBe('false');
  });

  it('a tab switch takes the Undo toast away', async () => {
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, MATCH)] });
    await open();
    await load(/^Load \$match/);
    await screen.findByRole('button', { name: 'Undo' });
    act(() => m.live.go('b'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('an Undo clicked as the tab changes never writes to the other tab', async () => {
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, MATCH)] });
    await open();
    await load(/^Load \$match/);
    const button = await screen.findByRole('button', { name: 'Undo' });
    act(() => m.live.go('b'));
    // On its way out, it can still be clicked.
    fireEvent.click(button);
    expect(m.live.tabs.b.stages.map((s) => s.op)).toEqual(['$count']);
    expect(m.ops()).toEqual(['$match', '$limit']);
  });

  it('an Undo clicked as the view goes away does nothing', async () => {
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, MATCH)] });
    await open();
    await load(/^Load \$match/);
    const button = await screen.findByRole('button', { name: 'Undo' });
    act(() => m.live.leaveView());
    fireEvent.click(button);
    expect(m.ops()).toEqual(['$match', '$limit']);
  });

  it('Undo closes a save dialog opened on the loaded pipeline, which would save the restored one', async () => {
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, MATCH)] });
    await open();
    await load(/^Load \$match/);
    const button = await screen.findByRole('button', { name: 'Undo' });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save as…' }));
    await screen.findByRole('dialog', { name: /save/i });
    fireEvent.click(button);
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /save/i })).toBeNull());
  });

  it('is unavailable during a run, and says why', async () => {
    const running = deferred<AggResult>();
    mount({ a: { stages: [stage(1, '$sort')] }, agg: { run: () => running.promise } });
    fireEvent.click(runButton());
    await waitFor(() => expect(historyButton().getAttribute('aria-disabled')).toBe('true'));
    fireEvent.click(historyButton());
    expect(screen.queryByRole('textbox', { name: 'Search recent pipelines' })).toBeNull();
    await userEvent.hover(historyButton());
    expect(await screen.findByText('History waits for the run to finish')).toBeTruthy();
    await act(async () => running.resolve(ranOk));
    await waitFor(() => expect(historyButton().getAttribute('aria-disabled')).toBeNull());
  });

  it.each(['lands', 'fails', 'asks to confirm a write'])('Undo during a run of the loaded pipeline: the run %s and is dropped', async (how) => {
    const running = deferred<AggResult>();
    const m = mount({ a: { stages: [stage(1, '$sort')], agentSeeded: true }, runs: [mine('r1', 1, MATCH)], agg: { run: () => running.promise } });
    await open();
    await load(/^Load \$match/);
    await waitFor(() => expect(m.ops()).toEqual(['$match', '$limit']));
    fireEvent.click(runButton());
    await undo();
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    await act(async () => {
      if (how === 'lands') running.resolve(ranOk);
      else if (how === 'fails') running.reject(new Error('boom'));
      else running.reject({ code: 'VALIDATION', message: 'writes', details: { kind: 'writeStage', writeStageOp: '$out', targetCollection: 'copy' } });
      await running.promise.catch(() => undefined);
    });
    await waitFor(() => expect(historyButton().getAttribute('aria-disabled')).toBeNull());
    expect(m.live.tabs.a.lastRun).toBeUndefined();
    expect(m.live.tabs.a.agentSeeded).toBe(true);
    expect(screen.queryByText('Confirm write')).toBeNull();
  });

  it('says a confirmed write failed when Undo came first, without putting the error on the restored pipeline', async () => {
    const writing = deferred<AggResult>();
    const run = vi.fn<IpcApi['agg']['run']>(async (input) => {
      if (input.allowWrite) return writing.promise;
      throw { code: 'VALIDATION', message: 'writes', details: { kind: 'writeStage', writeStageOp: '$merge', targetCollection: 'copy' } };
    });
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, [stage(1, '$merge', '{"into":"copy"}')])], agg: { run } });
    await open();
    await load(/^Load \$merge/);
    await waitFor(() => expect(m.ops()).toEqual(['$merge']));
    fireEvent.click(runButton());
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    await undo();
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    await act(async () => {
      writing.reject({ code: 'UNREACHABLE', message: 'connection lost' });
      await writing.promise.catch(() => undefined);
    });
    expect(await screen.findByText('The $merge write on shop.orders failed')).toBeTruthy();
    expect(screen.getByText(/connection lost.*may already have written/)).toBeTruthy();
    expect(m.live.tabs.a.lastRun).toBeUndefined();
  });

  it.each(['lands', 'fails'])('a Save as still in flight when Undo is clicked: it %s and never links the restored pipeline', async (how) => {
    const saving = deferred<SavedQuery>();
    const m = mount({ a: { stages: [stage(1, '$sort')], savedId: 's0', name: 'Old', dirty: false }, runs: [mine('r1', 1, MATCH)], saved: { create: () => saving.promise } });
    await open();
    await load(/^Load \$match/);
    const button = await screen.findByRole('button', { name: 'Undo' });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save as…' }));
    const dialog = await screen.findByRole('dialog', { name: /save/i });
    fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'New' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Save/ }));
    fireEvent.click(button);
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    await act(async () => {
      if (how === 'lands') saving.resolve({ id: 's1', name: 'New' } as SavedQuery);
      else saving.reject({ code: 'CONFLICT', message: 'taken' });
      await saving.promise.catch(() => undefined);
    });
    expect(await screen.findByText(how === 'lands' ? 'Saved pipeline “New”' : 'A pipeline named "New" already exists.')).toBeTruthy();
    expect(m.live.tabs.a).toMatchObject({ savedId: 's0', name: 'Old', dirty: false });
  });

  it('a Save still in flight when another pipeline is loaded never marks that one as saved', async () => {
    const saving = deferred<SavedQuery>();
    const update = vi.fn(() => saving.promise);
    const m = mount({ a: { stages: [stage(1, '$sort')], savedId: 's0', name: 'Old', dirty: true }, runs: [mine('r1', 1, MATCH)], saved: { update } });
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await open();
    await load(/^Load \$match/);
    await waitFor(() => expect(m.ops()).toEqual(['$match', '$limit']));
    await act(async () => saving.resolve({ id: 's0', name: 'Old' } as SavedQuery));
    expect(await screen.findByText('Saved pipeline “Old”')).toBeTruthy();
    expect(m.live.tabs.a.dirty).toBe(true);
  });

  it('Undo closes an open write confirm, whose Proceed would write with the restored stages', async () => {
    const run = vi.fn<IpcApi['agg']['run']>(async () => {
      throw { code: 'VALIDATION', message: 'writes', details: { kind: 'writeStage', writeStageOp: '$out', targetCollection: 'copy' } };
    });
    const m = mount({ a: { stages: [stage(1, '$sort')] }, runs: [mine('r1', 1, [stage(1, '$out', '"copy"')])], agg: { run } });
    await open();
    await load(/^Load \$out/);
    await waitFor(() => expect(m.ops()).toEqual(['$out']));
    const button = await screen.findByRole('button', { name: 'Undo' });
    fireEvent.click(runButton());
    await screen.findByRole('button', { name: 'Proceed' });
    fireEvent.click(button);
    await waitFor(() => expect(m.ops()).toEqual(['$sort']));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Proceed' })).toBeNull());
    expect(run).toHaveBeenCalledTimes(1);
  });
});

// #1140: the one AggregationTab patches whichever tab is active, so a removed
// stage's Undo has to go with the tab it was removed from.
describe('Undo of a removed stage across tabs', () => {
  const removeFirst = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Actions for stage 1' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    return screen.findByRole('button', { name: 'Undo' });
  };

  it('puts the stage back in its own tab', async () => {
    const m = mount({ a: { stages: [stage(1, '$match')] } });
    fireEvent.click(await removeFirst());
    await waitFor(() => expect(m.ops()).toEqual(['$match']));
  });

  it('a tab switch takes the toast away', async () => {
    const m = mount({ a: { stages: [stage(1, '$match')] } });
    await removeFirst();
    act(() => m.live.go('b'));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('clicked as the tab changes, it never writes to the other tab', async () => {
    const m = mount({ a: { stages: [stage(1, '$match')] } });
    const button = await removeFirst();
    act(() => m.live.go('b'));
    fireEvent.click(button);
    expect(m.live.tabs.b.stages.map((s) => s.op)).toEqual(['$count']);
    expect(m.ops()).toEqual([]);
  });
});
