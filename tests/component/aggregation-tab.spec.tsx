import React from 'react';
import type { IpcApi } from '@shared/ipc';
import { beforeAll, describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act, within } from '../helpers/render';
import { clearUndoStore, latestUndo, recordUndo } from '../../src/pages/Workspace/undoStore';
import userEvent from '@testing-library/user-event';
import { DarkCtx } from '../../src/ThemeContext';
import { AggregationTab } from '../../src/pages/Workspace/Aggregation/AggregationTab';
import { notifications } from '@mantine/notifications';
import { commandRegistry } from '../../src/commands/registry';
import { _resetTabRequestsForTests, requestTab, tabRequested } from '../../src/pages/Workspace/tabRequest';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { invalidateSampleSchemaCache } from '../../src/features/fieldSuggestions/sources/sampleSchemaSource';
import { invalidateSchemaEnumCache } from '../../src/features/fieldSuggestions/sources/schemaEnumSource';
import { DEFAULT_AGGREGATION_TAB_STATE } from '@shared/defaults';
import type { AggregationTabState, AggStagePreview } from '@shared/types';
import { loadScriptEditor } from '../helpers/loadScriptEditor';

// CodeMirror needs layout APIs jsdom lacks; an <input> stands in, forwarding
// the props the stage card uses. Mod-Shift-Enter is claimed (preventDefault)
// the way CodeMirror's keymap claims a handled key.
const completionSources = vi.hoisted(
  () => new Map<string, () => import('@codemirror/autocomplete').CompletionSource>(),
);

vi.mock('../../src/components/ScriptEditor', () => ({
  ScriptEditor: ({ value, onChange, onBlur, onRunAlt, testId, ariaLabel, completionSource }: import('../../src/components/ScriptEditor').ScriptEditorProps) => {
    if (testId && completionSource) completionSources.set(testId, completionSource);
    return (
    <input
      data-testid={testId}
      aria-label={ariaLabel}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onBlur?.()}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'Enter' && onRunAlt) {
          e.preventDefault();
          onRunAlt();
        }
      }}
    />
    );
  },
}));

// Spied so each write path can be checked for dropping the cached enum suggestions.
vi.mock('../../src/features/fieldSuggestions/sources/schemaEnumSource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/fieldSuggestions/sources/schemaEnumSource')>()),
  invalidateSchemaEnumCache: vi.fn(),
}));

// Mocked at the exact module AggregationTab imports; the rest stays real
// because the tab reaches the suggestion sources through their barrel.
vi.mock('../../src/features/fieldSuggestions/sources/sampleSchemaSource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/fieldSuggestions/sources/sampleSchemaSource')>()),
  invalidateSampleSchemaCache: vi.fn(),
}));

/**
 * Unlike `renderTab` below (a static `state` prop + a noop `onPatch` spy —
 * fine for smoke tests), T2.1's stale/write-warning coverage needs
 * `onChangeOp` -> `onPatch` -> `setOp` to actually flow back into rendered
 * props, since the DOM only reflects `state.stages` as owned by this
 * wrapper's own `useState`.
 */
function renderStatefulTab(initial: AggregationTabState) {
  function StatefulTab() {
    const [state, setState] = React.useState<AggregationTabState>(initial);
    const onPatch = (patch: Partial<AggregationTabState>) =>
      setState((s) => ({ ...s, ...patch }));
    return (
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={state}
          darkMode={false}
          sourceCount={42}
          onPatch={onPatch}
        />
      </DarkCtx.Provider>
    );
  }
  return render(<StatefulTab />);
}

/** Deletes stage `n` (1-based) through its card's `⋯` menu. */
async function deleteStage(n: number) {
  await userEvent.click(screen.getByRole('button', { name: `Actions for stage ${n}` }));
  fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
}

/** Opens `Save ▾` and returns its item named `name`. */
async function saveItem(name: 'Save' | 'Save as…') {
  await userEvent.click(screen.getByRole('button', { name: 'Save' }));
  return screen.findByRole('menuitem', { name });
}

function opTrigger(index = 1) {
  return screen.getByRole('button', {
    name: new RegExp(`Change operator for stage ${index}`),
  });
}

function optionFor(op: string) {
  const opt = screen.getAllByRole('option').find((el) => el.textContent?.startsWith(op));
  if (!opt) throw new Error(`no option found starting with ${op}`);
  return opt;
}

beforeEach(() => installAtelierMock());
afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

function renderTab(state: AggregationTabState = DEFAULT_AGGREGATION_TAB_STATE) {
  const onPatch = vi.fn();
  const result = render(
    <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={state}
          darkMode={false}
          sourceCount={42}
          onPatch={onPatch}
        />
    </DarkCtx.Provider>,
  );
  return { ...result, onPatch };
}

/**
 * P1-12 smoke coverage for AggregationTab. Verifies the component mounts
 * with empty + populated pipelines and renders the OutputPanel + StageAccordion
 * subtrees. Deeper interaction coverage lives in those components' own
 * spec files.
 */
beforeAll(loadScriptEditor);

describe('AggregationTab — smoke', () => {
  it('mounts with the default empty pipeline state', () => {
    const { container } = renderTab();
    expect(container.textContent).toContain('orders');
    expect(screen.getByRole('region', { name: 'Preview' })).toBeTruthy();
  });

  it('renders existing stages from state', () => {
    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [
        { id: 1, op: '$match', body: '{ status: "active" }', enabled: true },
        { id: 2, op: '$limit', body: '10', enabled: true },
      ],
    };
    const { container } = renderTab(state);
    expect(container.textContent).toContain('$match');
    expect(container.textContent).toContain('$limit');
  });

  /**
   * Regression guard for the ExplainDrawer prop-shape refactor (X-Ticket
   * 98 / T0.1): Aggregation's Explain flow must still call api.agg.explain
   * with stages/verbosity/cancelToken and surface writeStageOmitted, exactly
   * as before the drawer was generalized to accept an injected fetcher.
   */
  it('Explain still calls api.agg.explain with stages/verbosity/cancelToken', async () => {
    const explainSpy = vi.fn<IpcApi['agg']['explain']>(async () => ({
      plan: { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } },
      verbosity: 'queryPlanner',
      writeStageOmitted: true,
    }));
    installAtelierMock({ agg: { explain: explainSpy, cancel: async () => undefined } });

    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    };
    renderTab(state);

    const explainBtn = await screen.findByRole('button', { name: 'Explain' });
    fireEvent.click(explainBtn);

    await waitFor(() => {
      expect(explainSpy).toHaveBeenCalledTimes(1);
    });
    const args = explainSpy.mock.calls[0]?.[0];
    expect(args?.stages).toEqual(state.stages);
    expect(args?.verbosity).toBe('queryPlanner');
    expect(typeof args?.cancelToken).toBe('string');

    const dialog = await screen.findByRole('dialog', { name: 'Explain plan' });
    await waitFor(() => {
      expect(dialog.textContent).toContain('Stages with write ops were omitted');
    });
  });

  // W16 Tier 4 acceptance: "a COLLSCAN explain for a find shows the action;
  // an aggregation explain does not". AggregationTab passes no
  // `onCreateIndex` to ExplainDrawer — only a find has a filter
  // `suggestIndex` can read — so the button must never render here, even on
  // a COLLSCAN with an otherwise-identical summary strip to the find case.
  it('a COLLSCAN explain shows no "Create an index for this query" action', async () => {
    const explainSpy = vi.fn<IpcApi['agg']['explain']>(async () => ({
      plan: { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } },
      verbosity: 'queryPlanner',
      writeStageOmitted: false,
    }));
    installAtelierMock({ agg: { explain: explainSpy, cancel: async () => undefined } });

    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    };
    renderTab(state);

    fireEvent.click(await screen.findByRole('button', { name: 'Explain' }));

    const dialog = await screen.findByRole('dialog', { name: 'Explain plan' });
    await waitFor(() => expect(dialog.textContent).toContain('COLLSCAN'));
    expect(screen.queryByTestId('explain-create-index')).toBeNull();
  });
});

/**
 * T2.1 — the stage op is now editable in place, which raises the primary
 * correctness risk: the run/stale signature used to be keyed on `body`
 * alone (AggregationTab.tsx:74,164), so an op-only change would silently
 * keep reading as "fresh". These tests drive a real op change through a
 * stateful onPatch to prove the fix (stageSig, keyed on op+body).
 */
describe('AggregationTab — editable stage operator (T2.1)', () => {
  it('AC6: changing a stage op after a run marks it stale even though its body is unchanged', async () => {
    const runSpy = vi.fn(async () => ({
      rows: [],
      durationMs: 5,
      stageCounts: { 1: 10 },
      stageSamples: { 1: [] },
      hasMore: false,
    }));
    installAtelierMock({ agg: { run: runSpy, cancel: async () => undefined } });

    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    };
    const { container } = renderStatefulTab(state);

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByText('10').length).toBeGreaterThan(0));

    // Freshly run: no stale marker yet.
    expect(container.querySelector('[title="Stale (edited since last run)"]')).toBeNull();

    // Change the op only — body is untouched.
    fireEvent.click(opTrigger());
    fireEvent.click(optionFor('$sort'));

    await waitFor(() => {
      expect(container.querySelector('[title="Stale (edited since last run)"]')).not.toBeNull();
    });
  });

  it('AC5: changing a stage op to $out shows the write-warning strip; changing away hides it', async () => {
    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    };
    renderStatefulTab(state);

    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(opTrigger());
    fireEvent.click(optionFor('$out'));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This stage writes to MongoDB');

    fireEvent.click(opTrigger());
    fireEvent.click(optionFor('$match'));

    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
  });
});

/**
 * N0.4 — per-stage aggregation preview has no in-flight guard: firing
 * "Run to here" twice for the same stage in quick succession used to let
 * whichever `previewUpToStage` response landed LAST win, even if it was the
 * older (first) call resolving after the newer (second) one. This is a
 * SAME-STAGE race — a monotonic per-stage token must drop the stale
 * response. The cross-stage case (two different stages resolving
 * back-to-back) is a separate, pre-existing, out-of-scope issue.
 */
describe('AggregationTab — per-stage preview race guard (N0.4)', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it('drops a stale (older) preview response when a newer call for the same stage resolves first', async () => {
    const deferreds: ReturnType<typeof deferred<AggStagePreview>>[] = [];
    const previewSpy = vi.fn(() => {
      const d = deferred<AggStagePreview>();
      deferreds.push(d);
      return d.promise;
    });
    installAtelierMock({
      agg: { previewUpToStage: previewSpy, cancel: async () => undefined },
    });

    const state: AggregationTabState = {
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
      activeStageId: 1,
    };
    renderStatefulTab(state);

    const runToHereBtn = await screen.findByRole('button', { name: 'Run to here' });

    // Fire "Run to here" twice for the SAME stage — tokens 1 and 2. Both
    // dispatches are wrapped in a single outer `act()` so React's automatic
    // batching defers the re-render (and thus the button's `disabled`
    // attribute) until after both clicks land — otherwise the in-flight
    // guard's own disabled-button UX would mask the underlying race this
    // test exists to catch (a real double-click can still beat a render).
    act(() => {
      fireEvent.click(runToHereBtn);
      fireEvent.click(runToHereBtn);
    });

    await waitFor(() => expect(previewSpy).toHaveBeenCalledTimes(2));

    const sampleA = [{ marker: 'STALE_TOKEN_1' }];
    const sampleB = [{ marker: 'FRESH_TOKEN_2' }];

    // Resolve the NEWER call (token 2) first...
    deferreds[1].resolve({ stageId: 1, count: 222, sample: sampleB });
    await waitFor(() => {
      expect(screen.getByText(/FRESH_TOKEN_2/)).toBeTruthy();
    });

    // ...then resolve the OLDER call (token 1). Without the token guard this
    // clobbers the freshly-committed newer preview with stale data.
    deferreds[0].resolve({ stageId: 1, count: 111, sample: sampleA });

    // Flush microtasks so a (buggy) unconditional commit would have applied.
    await new Promise((r) => setTimeout(r, 0));

    expect(screen.queryByText(/STALE_TOKEN_1/)).toBeNull();
    expect(screen.getByText(/FRESH_TOKEN_2/)).toBeTruthy();
  });
});

/**
 * X14 §4 — a stage the user never clicked into has never blurred,
 * so the editor's own repair never fired. `addStage` writes a Shell Syntax
 * template straight into state and the validator now passes it, which is
 * exactly how Run and Explain become enabled on text `ejsonParse` would refuse
 * in the main process. Deliberately no `fireEvent.blur` anywhere below.
 */
describe('AggregationTab — Shell Syntax on the button-less run paths (X14 §4)', () => {
  const SHELL_STAGES: AggregationTabState['stages'] = [
    { id: 1, op: '$group', body: '{\n  _id: "$field",\n  count: { $sum: 1 }\n}', enabled: true },
    { id: 2, op: '$sort', body: '{ field: 1 }', enabled: true },
  ];
  const CANONICAL = [
    '{\n  "_id": "$field",\n  "count": { "$sum": 1 }\n}',
    '{ "field": 1 }',
  ];

  it('Run repairs every stage body before it crosses IPC, with no editor blur', async () => {
    const runSpy = vi.fn<IpcApi['agg']['run']>(async () => ({
      rows: [],
      durationMs: 1,
      stageCounts: {},
      stageSamples: {},
      hasMore: false,
    }));
    installAtelierMock({ agg: { run: runSpy, cancel: async () => undefined } });

    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: SHELL_STAGES });

    const runBtn = screen.getByRole('button', { name: 'Run' });
    expect(runBtn.hasAttribute('disabled')).toBe(false);
    fireEvent.click(runBtn);

    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    expect(runSpy.mock.calls[0]![0].stages.map((s) => s.body)).toEqual(CANONICAL);
    // The line count and per-line indentation of the multi-line body survive
    // the trip — a reprint would flatten them, and no shape check would notice.
    const first = runSpy.mock.calls[0]![0].stages[0]!.body;
    expect(first.split('\n')).toHaveLength(4);
    expect(first.split('\n').map((l) => /^[ \t]*/.exec(l)![0])).toEqual(['', '  ', '  ', '']);
  });

  it('Explain repairs every stage body before it crosses IPC, with no editor blur', async () => {
    const explainSpy = vi.fn<IpcApi['agg']['explain']>(async () => ({
      plan: { queryPlanner: { winningPlan: { stage: 'COLLSCAN' } } },
      verbosity: 'queryPlanner',
      writeStageOmitted: false,
    }));
    installAtelierMock({ agg: { explain: explainSpy, cancel: async () => undefined } });

    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: SHELL_STAGES });

    fireEvent.click(screen.getByRole('button', { name: 'Explain' }));

    await waitFor(() => expect(explainSpy).toHaveBeenCalledTimes(1));
    expect(explainSpy.mock.calls[0]![0].stages.map((s) => s.body)).toEqual(CANONICAL);
  });

  it('the repaired bodies are written back into the tab state, not only sent', async () => {
    const runSpy = vi.fn<IpcApi['agg']['run']>(async () => ({
      rows: [],
      durationMs: 1,
      stageCounts: {},
      stageSamples: {},
      hasMore: false,
    }));
    installAtelierMock({ agg: { run: runSpy, cancel: async () => undefined } });

    const onPatch = vi.fn();
    render(
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={{ ...DEFAULT_AGGREGATION_TAB_STATE, stages: SHELL_STAGES }}
          darkMode={false}
          sourceCount={42}
          onPatch={onPatch}
        />
      </DarkCtx.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));

    const patched = onPatch.mock.calls
      .map(([p]) => p as Partial<AggregationTabState>)
      .find((p) => p.stages);
    expect(patched?.stages?.map((s) => s.body)).toEqual(CANONICAL);
  });

  it('leaves stages that are already Canonical EJSON untouched — no patch at all', async () => {
    const runSpy = vi.fn<IpcApi['agg']['run']>(async () => ({
      rows: [],
      durationMs: 1,
      stageCounts: {},
      stageSamples: {},
      hasMore: false,
    }));
    installAtelierMock({ agg: { run: runSpy, cancel: async () => undefined } });

    const stages: AggregationTabState['stages'] = [
      { id: 1, op: '$match', body: '{ "a"  : 1 }', enabled: true },
    ];
    const onPatch = vi.fn();
    render(
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={{ ...DEFAULT_AGGREGATION_TAB_STATE, stages }}
          darkMode={false}
          sourceCount={42}
          onPatch={onPatch}
        />
      </DarkCtx.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));

    expect(runSpy.mock.calls[0]![0].stages).toEqual(stages);
    expect(onPatch.mock.calls.some(([p]) => (p as Partial<AggregationTabState>).stages)).toBe(false);
  });

  // Save is the last path that reads `stages` without a blur first.
  // Reached from the command palette, nothing focuses the editor, so this
  // whole block deliberately never calls `fireEvent.blur`: a test that blurs
  // cannot see the bug.
  it('Save persists repaired bodies, with no editor blur', async () => {
    const updateSpy = vi.fn<IpcApi['saved']['update']>(async () => ({
      id: 's1',
      connectionId: 'c1',
      name: 'p',
      dbName: 'app',
      collection: 'orders',
      kind: 'aggregation',
      payload: { kind: 'aggregation', stages: [] },
      createdAt: '',
      updatedAt: '',
    }));
    installAtelierMock({ saved: { update: updateSpy } });

    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: SHELL_STAGES,
      savedId: 's1',
      name: 'p',
      dirty: true,
    });

    fireEvent.click(await saveItem('Save'));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledTimes(1));
    const payload = updateSpy.mock.calls[0]![0].patch.payload;
    if (payload?.kind !== 'aggregation') throw new Error('expected an aggregation payload');
    expect(payload.stages.map((s) => s.body)).toEqual(CANONICAL);
  });

  // `WorkspaceStateService.list` restores the stored stages of a saved-pipeline tab that is
  // clean and has none, on the footing that every edit leaves the tab dirty. Emptying the
  // pipeline by hand is the edit that would otherwise look the same as a never-loaded tab.
  it('removing the last stage leaves a saved pipeline dirty, not clean and empty', async () => {
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
      savedId: 's1',
      name: 'p',
    });
    expect(screen.queryByLabelText('Unsaved changes')).toBeNull();

    await deleteStage(1);

    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
  });

  // docs/adr/0013 — stage delete is local editor state: no confirm, an Undo
  // toast instead. `renderStatefulTab`, not `renderTab`: the restore has to
  // round-trip through `onPatch` and come back as props for the accordion to
  // show the stage again.
  describe('remove stage — Undo toast (docs/adr/0013)', () => {
    function opAt(index: number) {
      return screen.getByRole('button', {
        name: new RegExp(`Change operator for stage ${index + 1} \\(currently \\$`),
      }).getAttribute('aria-label');
    }

    it('restores the removed stage at its index', async () => {
      renderStatefulTab({
        ...DEFAULT_AGGREGATION_TAB_STATE,
        stages: [
          { id: 1, op: '$match', body: '{}', enabled: true },
          { id: 2, op: '$sort', body: '{}', enabled: true },
        ],
      });

      expect(opAt(0)).toMatch(/\$match/);
      expect(opAt(1)).toMatch(/\$sort/);

      await deleteStage(1);

      // $match is gone; $sort shifted up to index 0.
      expect(opAt(0)).toMatch(/\$sort/);
      expect(screen.queryByRole('button', { name: 'Change operator for stage 2 (currently $sort)' })).toBeNull();

      const undo = await screen.findByRole('button', { name: 'Undo' });
      fireEvent.click(undo);

      await waitFor(() => expect(opAt(0)).toMatch(/\$match/));
      expect(opAt(1)).toMatch(/\$sort/);
    });

    /**
     * MUTATION TARGET — drop the `index` argument in `onRemoveStage`'s Undo
     * `onClick` (always restore at 0, say) and this goes red: $limit ends up
     * first instead of last.
     */
    it('a second delete replaces the first toast\'s Undo target', async () => {
      renderStatefulTab({
        ...DEFAULT_AGGREGATION_TAB_STATE,
        stages: [
          { id: 1, op: '$match', body: '{}', enabled: true },
          { id: 2, op: '$sort', body: '{}', enabled: true },
          { id: 3, op: '$limit', body: '5', enabled: true },
        ],
      });

      // Remove $match (index 0).
      await deleteStage(1);
      await screen.findByRole('button', { name: 'Undo' });

      // Remove what is now index 1 ($limit) — only one Undo toast survives.
      // A non-zero index matters here: restoring at 0 instead of the
      // captured index would put $limit first instead of last.
      await deleteStage(2);
      await waitFor(() => expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1));

      fireEvent.click(screen.getByRole('button', { name: 'Undo' }));

      // $limit came back at the end, not at 0; $match stays gone.
      await waitFor(() => expect(opAt(1)).toMatch(/\$limit/));
      expect(opAt(0)).toMatch(/\$sort/);
      expect(screen.queryByRole('button', { name: /currently \$match\)/ })).toBeNull();
    });
  });
});

/**
 * A confirmed `$out`/`$merge` run writes to a collection the renderer can't
 * name (main parses the target out of the stage body), so the tab drops the
 * connection's field-suggestion samples. A run with no write stage, and a
 * write run still waiting on its confirmation, change nothing.
 */
describe('AggregationTab — field-suggestion sample after a write run', () => {
  const invalidate = vi.mocked(invalidateSampleSchemaCache);
  const WRITE_STAGES: AggregationTabState['stages'] = [
    { id: 1, op: '$match', body: '{}', enabled: true },
    { id: 2, op: '$out', body: '"monthly"', enabled: true },
  ];
  const writeBlocked = {
    code: 'VALIDATION',
    message: 'run blocked: write stage present',
    details: { kind: 'writeStage', writeStageOp: '$out', targetCollection: 'monthly' },
  };
  const ranOk = { rows: [], durationMs: 1, stageCounts: {}, stageSamples: {}, hasMore: false };

  beforeEach(() => {
    invalidate.mockClear();
    vi.mocked(invalidateSchemaEnumCache).mockClear();
  });

  it('is dropped for the connection once the confirmed write run settles', async () => {
    const run = vi.fn(async (input: { allowWrite?: boolean }) => {
      if (!input.allowWrite) throw writeBlocked;
      return ranOk;
    });
    installAtelierMock({ agg: { run: run as never, cancel: async () => undefined } });
    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: WRITE_STAGES });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));

    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    expect(run.mock.calls[1]![0]).toMatchObject({ allowWrite: true });
    await waitFor(() => expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1'));
    await waitFor(() => expect(invalidateSchemaEnumCache).toHaveBeenCalledExactlyOnceWith('c1'));
  });

  // The `$out`/`$merge` target is parsed in main, so the renderer can't name
  // it: every undo on the Connection goes, or ⌘Z could reach past the write.
  it('a confirmed write run drops every undo on the Connection, even when it fails part-way', async () => {
    const ns = { connectionId: 'c1', dbName: 'shop', collection: 'orders' };
    recordUndo(ns, { auditId: 'older', label: 'Undo: field updated', onUndone: () => {} });
    const run = vi.fn(async (input: { allowWrite?: boolean }) => {
      throw input.allowWrite ? { code: 'INTERNAL', message: 'merge failed' } : writeBlocked;
    });
    installAtelierMock({ agg: { run: run as never, cancel: async () => undefined } });
    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: WRITE_STAGES });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    expect(latestUndo(ns)).toBeDefined();
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));

    await waitFor(() => expect(latestUndo(ns)).toBeUndefined());
    clearUndoStore();
  });

  it('is dropped even when the confirmed write run fails part-way', async () => {
    const run = vi.fn(async (input: { allowWrite?: boolean }) => {
      throw input.allowWrite ? { code: 'INTERNAL', message: 'merge failed' } : writeBlocked;
    });
    installAtelierMock({ agg: { run: run as never, cancel: async () => undefined } });
    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: WRITE_STAGES });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));

    await waitFor(() => expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1'));
    await waitFor(() => expect(invalidateSchemaEnumCache).toHaveBeenCalledExactlyOnceWith('c1'));
  });

  it('is kept while the write is still unconfirmed, and after a cancelled confirmation', async () => {
    const run = vi.fn(async () => {
      throw writeBlocked;
    });
    installAtelierMock({ agg: { run: run as never, cancel: async () => undefined } });
    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: WRITE_STAGES });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    // Wait for the dialog itself: while the blocked run is in flight the tab's
    // own run button also reads "Cancel".
    await screen.findByRole('button', { name: 'Proceed' });
    expect(invalidate).not.toHaveBeenCalled(); // blocked, nothing written yet
    expect(invalidateSchemaEnumCache).not.toHaveBeenCalled(); // blocked, nothing written yet
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await act(async () => {});

    expect(run).toHaveBeenCalledTimes(1);
    expect(invalidate).not.toHaveBeenCalled();
    expect(invalidateSchemaEnumCache).not.toHaveBeenCalled();
  });

  it('is kept by a run with no write stage', async () => {
    const run = vi.fn(async () => ranOk);
    installAtelierMock({ agg: { run: run as never, cancel: async () => undefined } });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(invalidate).not.toHaveBeenCalled();
    expect(invalidateSchemaEnumCache).not.toHaveBeenCalled();
  });
});

/**
 * Cancel on a confirmed write run. Main lets a `$out`/`$merge` that has
 * already been sent run to completion (the server would finish it anyway), so
 * the tab must not drop the run on Cancel: it waits, says it is stopping, and
 * reports what actually happened. A read-only run still stops at once.
 */
describe('AggregationTab — cancelling a run', () => {
  const WRITE_STAGES: AggregationTabState['stages'] = [
    { id: 1, op: '$match', body: '{}', enabled: true },
    { id: 2, op: '$out', body: '"monthly"', enabled: true },
  ];
  const writeBlocked = {
    code: 'VALIDATION',
    message: 'run blocked: write stage present',
    details: { kind: 'writeStage', writeStageOp: '$out', targetCollection: 'monthly' },
  };
  const ranOk = { rows: [], durationMs: 7, stageCounts: {}, stageSamples: {}, hasMore: false };

  // Mantine's notification store is module-global and outlives RTL's
  // unmount: one test's toast would still be on screen for the next one's
  // "no completion notice" assertion.
  afterEach(() => notifications.clean());

  function deferred<T>() {
    let resolve!: (v: T) => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  /** Starts a confirmed write run whose main-side promise is `pending`. */
  async function startWriteRun(pending: Promise<typeof ranOk>) {
    const run = vi.fn(async (input: { allowWrite?: boolean }) => {
      if (!input.allowWrite) throw writeBlocked;
      return pending;
    });
    const cancel = vi.fn(async () => undefined);
    installAtelierMock({ agg: { run: run as never, cancel: cancel as never } });
    renderStatefulTab({ ...DEFAULT_AGGREGATION_TAB_STATE, stages: WRITE_STAGES });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Proceed' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    return { run, cancel };
  }

  it('a refused cancel is logged and shown to the user', async () => {
    const log = vi.fn<IpcApi['app']['log']>(async () => undefined);
    installAtelierMock({
      app: { log },
      agg: {
        run: (() => new Promise(() => {})) as never,
        cancel: async () => {
          throw { code: 'INTERNAL', message: 'no such run' };
        },
      },
    });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Cancel failed')).toBeTruthy();
    expect(screen.getByText('no such run')).toBeTruthy();
    expect(log).toHaveBeenCalledWith({ level: 'warn', message: 'aggregation cancel failed: no such run', source: 'component' });
  });

  it('Run, Cancel and Stopping… are one width, so nothing beside them moves', async () => {
    const pending = deferred<typeof ranOk>();
    await startWriteRun(pending.promise);
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    const width = cancel.style.width;
    expect(width).not.toBe('');

    fireEvent.click(cancel);
    expect((await screen.findByRole('button', { name: /Stopping/ })).style.width).toBe(width);

    await act(async () => pending.resolve(ranOk));
    expect((await screen.findByRole('button', { name: 'Run' })).style.width).toBe(width);
  });

  it('a cancelled write run that completes shows its result and says the write ran to completion', async () => {
    const pending = deferred<typeof ranOk>();
    const { run, cancel } = await startWriteRun(pending.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    const token = (run.mock.calls[1]![0] as { cancelToken: string }).cancelToken;
    expect(cancel).toHaveBeenCalledExactlyOnceWith({ token });
    expect((await screen.findByRole('button', { name: /Stopping/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      await screen.findByText('Asking the server to stop the write stage.'),
    ).toBeTruthy();

    await act(async () => pending.resolve(ranOk));

    expect(
      await screen.findByText("The write couldn't be stopped, so it ran to completion."),
    ).toBeTruthy();
    expect(screen.queryByText(/· 7 ms/)).not.toBeNull();
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a write run cancelled before the write was sent stops without an error or a completion notice', async () => {
    const pending = deferred<typeof ranOk>();
    await startWriteRun(pending.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('button', { name: /Stopping/ });
    await act(async () => pending.reject({ code: 'TIMEOUT', message: 'cancelled' }));

    expect((await screen.findByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText(/ran to completion/)).toBeNull();
    expect(screen.queryByText(/Write stopped/)).toBeNull();
    expect(screen.queryByText(/cancelled/)).toBeNull();
    expect(screen.queryByText('· 7ms')).toBeNull();
  });

  it('a $out write killed on the server says its target was left unchanged', async () => {
    const pending = deferred<typeof ranOk>();
    await startWriteRun(pending.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('button', { name: /Stopping/ });
    await act(async () =>
      pending.reject({
        code: 'TIMEOUT',
        message: 'cancelled',
        details: { writeStageOp: '$out', partialWrite: false },
      }),
    );

    expect(
      await screen.findByText('Write stopped. The $out target was left unchanged.'),
    ).toBeTruthy();
    expect(screen.queryByText(/ran to completion/)).toBeNull();
    expect(screen.queryByText('· 7ms')).toBeNull();
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a $merge write killed on the server warns that some documents may already be written', async () => {
    const pending = deferred<typeof ranOk>();
    await startWriteRun(pending.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('button', { name: /Stopping/ });
    await act(async () =>
      pending.reject({
        code: 'TIMEOUT',
        message: 'cancelled',
        details: { writeStageOp: '$merge', partialWrite: true },
      }),
    );

    expect(
      await screen.findByText(
        'Write stopped. $merge may already have written some documents, and they stay in the target.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/left unchanged/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a cancelled write run that then fails shows the error, not a completion notice', async () => {
    const pending = deferred<typeof ranOk>();
    await startWriteRun(pending.promise);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await screen.findByRole('button', { name: /Stopping/ });
    await act(async () =>
      pending.reject({
        code: 'CONFLICT',
        message: '$merge with whenMatched: fail found an existing document',
        details: { mongoCode: 11000 },
      }),
    );

    // The "Stopping…" toast is an alert too; the pane state is the one with a test id.
    const alert = await screen.findByTestId('pane-state');
    expect(alert.getAttribute('role')).toBe('alert');
    expect(alert.textContent).toContain('CONFLICT: $merge with whenMatched: fail found an existing document');
    // The server's details, which no other surface shows, stay in the error text.
    expect(alert.textContent).toContain('"mongoCode": 11000');
    expect(screen.queryByText(/ran to completion/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a read-only run still stops at once and drops its late result', async () => {
    const pending = deferred<typeof ranOk>();
    const run = vi.fn(async () => pending.promise);
    const cancel = vi.fn(async () => undefined);
    installAtelierMock({ agg: { run: run as never, cancel: cancel as never } });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(cancel).toHaveBeenCalledTimes(1);
    expect((screen.getByRole('button', { name: 'Run' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByRole('button', { name: /Stopping/ })).toBeNull();
    await act(async () => pending.resolve(ranOk));
    expect(screen.queryByText('· 7ms')).toBeNull();
    expect(screen.queryByText(/ran to completion/)).toBeNull();
  });
});

// A successful run records the values its leading `$match` stages carried,
// so the builder's value popover can offer them later.
describe('AggregationTab — value recording', () => {
  const ranOk = { rows: [], durationMs: 1, stageCounts: {}, stageSamples: {}, hasMore: false };

  it('records the leading $match values after a successful run', async () => {
    const run = vi.fn(async () => ranOk);
    const recordFieldValues = vi.fn(async () => ({ recorded: 1 }));
    installAtelierMock({
      agg: { run: run as never, cancel: async () => undefined },
      recent: { recordFieldValues: recordFieldValues as never } as never,
    });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [
        { id: 1, op: '$match', body: '{ status: "x" }', enabled: true },
        { id: 2, op: '$group', body: '{ _id: "$kind" }', enabled: true },
      ],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() =>
      expect(recordFieldValues).toHaveBeenCalledExactlyOnceWith({
        connectionId: 'c1',
        dbName: 'app',
        collection: 'orders',
        entries: [{ field: 'status', value: 'x', valType: 'string', op: '$eq' }],
      }),
    );
  });

  it('records nothing for a pipeline without a leading $match', async () => {
    const run = vi.fn(async () => ranOk);
    const recordFieldValues = vi.fn(async () => ({ recorded: 0 }));
    installAtelierMock({
      agg: { run: run as never, cancel: async () => undefined },
      recent: { recordFieldValues: recordFieldValues as never } as never,
    });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$limit', body: '10', enabled: true }],
    });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    // Let the resolved run settle before asserting the absence.
    await act(async () => {
      await Promise.resolve();
    });
    expect(recordFieldValues).not.toHaveBeenCalled();
  });
});

describe('AggregationTab — Copy menu (#23)', () => {
  let writeText: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });
  afterEach(() => {
    delete (navigator as { clipboard?: Clipboard }).clipboard;
    notifications.clean();
  });

  const pipelineState = (body: string): AggregationTabState => ({
    ...DEFAULT_AGGREGATION_TAB_STATE,
    stages: [
      { id: 1, op: '$match', body, enabled: true },
      { id: 2, op: '$limit', body: '5', enabled: false },
    ],
  });

  const copyAs = async (label: string) => {
    fireEvent.click(screen.getByRole('button', { name: 'Copy pipeline' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: label }));
  };

  it('copies the enabled stages as a Canonical EJSON array, repairing Shell Syntax', async () => {
    const { onPatch } = renderTab(pipelineState('{ status: "open" }'));
    await copyAs('Pipeline (EJSON array)');
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('[{"$match":{"status":"open"}}]'));
    // Copying repairs a copy of the bodies, never the tab's own.
    expect(onPatch).not.toHaveBeenCalled();
  });

  it('copies a mongosh snippet with an ObjectId() literal and unquoted keys', async () => {
    renderTab(pipelineState('{ _id: ObjectId("64b7f0c2a1b2c3d4e5f60718") }'));
    await copyAs('mongosh');
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]![0]).toBe(
      'db.getCollection("orders").aggregate([{ $match: { _id: ObjectId("64b7f0c2a1b2c3d4e5f60718") } }])',
    );
  });

  it('is disabled while the pipeline does not validate', () => {
    renderTab(pipelineState('{ a: '));
    expect((screen.getByRole('button', { name: 'Copy pipeline' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// Save and Save as… live in one `Save ▾` menu (A01 §9.2). The trigger never
// takes the real `disabled` attribute, which is what makes Chromium blur a
// focused button; the inert state is the Save item's.
describe('AggregationTab — the Save menu', () => {
  const savedState = {
    ...DEFAULT_AGGREGATION_TAB_STATE,
    stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    savedId: 's1',
    name: 'p',
  } satisfies AggregationTabState;

  const updateOk = async () => ({
    id: 's1',
    connectionId: 'c1',
    name: 'p',
    dbName: 'app',
    collection: 'orders',
    kind: 'aggregation' as const,
    payload: { kind: 'aggregation' as const, stages: [] },
    createdAt: '',
    updatedAt: '',
  });

  it('holds Save and Save as…, and its trigger is never disabled', async () => {
    renderStatefulTab(savedState);
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    const items = (await screen.findAllByRole('menuitem')).map((i) => i.textContent);
    expect(items).toEqual(['Save', 'Save as…']);
    // "Save as" is named once in the whole view.
    expect(screen.getAllByText(/Save as/)).toHaveLength(1);
  });

  it('Save as… opens the save dialog', async () => {
    renderStatefulTab(savedState);
    fireEvent.click(await saveItem('Save as…'));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('a clean pipeline: Save is unavailable, and a click saves nothing', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(updateOk);
    installAtelierMock({ saved: { update } });
    renderStatefulTab(savedState);

    const save = await saveItem('Save');
    expect(save.hasAttribute('disabled')).toBe(true);

    fireEvent.click(save);
    expect(update).not.toHaveBeenCalled();
  });

  it('a successful save clears dirty, and Save goes unavailable', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(updateOk);
    installAtelierMock({ saved: { update } });
    renderStatefulTab({ ...savedState, dirty: true });

    const save = await saveItem('Save');
    expect(save.hasAttribute('disabled')).toBe(false);
    fireEvent.click(save);

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByLabelText('Unsaved changes')).toBeNull());
    expect((await saveItem('Save')).hasAttribute('disabled')).toBe(true);
  });
});
describe('AggregationTab — Save on a pipeline deleted since it was opened', () => {
  it('unlinks the tab, says so, and asks for a name', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(async () => {
      throw { code: 'NOT_FOUND', message: 'saved query s1' };
    });
    installAtelierMock({ saved: { update } });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
      savedId: 's1',
      name: 'p',
      dirty: true,
    });

    fireEvent.click(await saveItem('Save'));

    expect(await screen.findByRole('dialog')).toBeTruthy();
    expect(screen.queryByText('Save failed')).toBeNull();
    expect(screen.getByLabelText('Unsaved changes')).toBeTruthy();
    expect(update).toHaveBeenCalledTimes(1);
  });
});

// The palette command reaches the same save as the button, so the button's
// inert states (nothing changed, a run in flight) have to hold for it too.
describe('AggregationTab — the "Save pipeline" palette command', () => {
  const savedState = {
    ...DEFAULT_AGGREGATION_TAB_STATE,
    stages: [{ id: 1, op: '$match', body: '{}', enabled: true }],
    savedId: 's1',
    name: 'p',
  } satisfies AggregationTabState;

  const updateOk = async () => ({
    id: 's1',
    connectionId: 'c1',
    name: 'p',
    dbName: 'app',
    collection: 'orders',
    kind: 'aggregation' as const,
    payload: { kind: 'aggregation' as const, stages: [] },
    createdAt: '',
    updatedAt: '',
  });

  function runSaveCommand() {
    const cmd = commandRegistry.list().find((c) => c.id === 'agg.save');
    if (!cmd) throw new Error('agg.save is not registered');
    act(() => {
      void cmd.perform({ pathname: '/workspace', connectionId: 'c1' });
    });
  }

  it('saves nothing on a clean pipeline', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(updateOk);
    installAtelierMock({ saved: { update } });
    renderStatefulTab(savedState);

    runSaveCommand();
    await act(async () => {});

    expect(update).not.toHaveBeenCalled();
  });

  it('saves nothing while a run is in flight', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(updateOk);
    const run = vi.fn<IpcApi['agg']['run']>(() => new Promise(() => {}));
    installAtelierMock({ saved: { update }, agg: { run } });
    renderStatefulTab({ ...savedState, dirty: true });

    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    runSaveCommand();
    await act(async () => {});

    expect(update).not.toHaveBeenCalled();
  });

  it('still saves a dirty, idle pipeline', async () => {
    const update = vi.fn<IpcApi['saved']['update']>(updateOk);
    installAtelierMock({ saved: { update } });
    renderStatefulTab({ ...savedState, dirty: true });

    runSaveCommand();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  });
});

describe('AggregationTab — a Run asked from outside (the palette’s saved pipeline Run)', () => {
  afterEach(() => _resetTabRequestsForTests());

  it('runs once for its own tab, and leaves another tab’s request alone', async () => {
    const runSpy = vi.fn(async () => ({ rows: [], durationMs: 5, stageCounts: {}, stageSamples: {}, hasMore: false }));
    installAtelierMock({ agg: { run: runSpy, cancel: async () => undefined } });
    requestTab('runPipeline', 'other');
    render(
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={{ ...DEFAULT_AGGREGATION_TAB_STATE, stages: [{ id: 1, op: '$match', body: '{}', enabled: true }] }}
          darkMode={false}
          sourceCount={42}
          onPatch={vi.fn()}
          tabId="t1"
        />
      </DarkCtx.Provider>,
    );
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(runSpy).not.toHaveBeenCalled();
    expect(tabRequested('runPipeline', 'other')).toBe(true);
    act(() => requestTab('runPipeline', 't1'));
    await waitFor(() => expect(runSpy).toHaveBeenCalledTimes(1));
    expect(tabRequested('runPipeline', 't1')).toBe(false);
  });
});

// ─── A01 §9: stages beside their preview ───────────────────────────────────

const twoStages: AggregationTabState = {
  ...DEFAULT_AGGREGATION_TAB_STATE,
  stages: [
    { id: 1, op: '$match', body: '{}', enabled: true },
    { id: 2, op: '$group', body: '{"_id": "$a"}', enabled: true },
  ],
};

const previewHeading = () => screen.getByTestId('preview-heading').textContent;
const summary = (id: number) => document.querySelector<HTMLElement>(`[data-stage-summary="${id}"]`)!;

/** A `matchMedia` that answers the one-panel width query only. */
function stubNarrowWindow(narrow: boolean) {
  const real = window.matchMedia;
  vi.stubGlobal('matchMedia', (query: string) =>
    query.startsWith('(max-width') ? ({ ...real(query), matches: narrow } as MediaQueryList) : real(query),
  );
}

describe('AggregationTab — regions (A01 §9.1)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('draws a pipeline bar, a stages column and a preview column, and no outline', () => {
    renderTab(twoStages);
    expect(screen.getByTestId('pipeline-bar')).toBeTruthy();
    const stagesColumn = screen.getByRole('region', { name: 'Stages' });
    expect(screen.getByRole('region', { name: 'Preview' })).toBeTruthy();
    expect(screen.queryByText('Pipeline', { exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: /Jump to stage/ })).toBeNull();
    // Every stage appears once, in order, numbered.
    const cards = within(stagesColumn).getAllByRole('group', { name: /^Stage \d/ });
    expect(cards.map((c) => c.getAttribute('aria-label'))).toEqual(['Stage 1: $match', 'Stage 2: $group']);
  });

  it('puts the preview beside the stages, sized by a keyboard-operable divider', () => {
    stubNarrowWindow(false);
    renderTab(twoStages);
    const divider = screen.getByRole('separator', { name: 'Resize stages column' });
    expect(divider.getAttribute('aria-valuenow')).toBe('480');
    fireEvent.keyDown(divider, { key: 'ArrowRight' });
    expect(divider.getAttribute('aria-valuenow')).toBe('490');
    expect(screen.getByRole('region', { name: 'Stages' }).style.width).toBe('490px');
    fireEvent.keyDown(divider, { key: 'Home' });
    expect(divider.getAttribute('aria-valuenow')).toBe('320');
    expect(screen.queryByRole('separator', { name: 'Resize output panel' })).toBeNull();
  });

  it('stacks the preview under the stages below 1100px, with no toggle and the height handle back', () => {
    stubNarrowWindow(true);
    renderTab(twoStages);
    expect(screen.queryByRole('separator', { name: 'Resize stages column' })).toBeNull();
    expect(screen.getByRole('separator', { name: 'Resize output panel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Stack preview under stages' })).toBeNull();
  });

  it('stacks by the preview header toggle on a wide window, and goes back beside', () => {
    stubNarrowWindow(false);
    renderTab(twoStages);
    const toggle = screen.getByRole('button', { name: 'Stack preview under stages' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggle);
    expect(screen.getByRole('separator', { name: 'Resize output panel' })).toBeTruthy();
    expect(screen.queryByRole('separator', { name: 'Resize stages column' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Stack preview under stages' }));
    expect(screen.getByRole('separator', { name: 'Resize stages column' })).toBeTruthy();
  });

  it('Run is the view’s only filled button', () => {
    const { container } = renderTab(twoStages);
    const filled = [...container.querySelectorAll('button[data-variant="filled"]')];
    expect(filled.map((b) => b.textContent)).toEqual([expect.stringMatching(/^Run/)]);
  });
});

describe('AggregationTab — several stages open', () => {
  const expanded = (id: number) => summary(id).getAttribute('aria-expanded');
  const toggle = () => screen.getByRole('switch', { name: 'Several stages open' }) as HTMLInputElement;

  it('keeps the single-open accordion by default', () => {
    renderStatefulTab(twoStages);
    expect(toggle().checked).toBe(false);
    fireEvent.click(summary(1));
    fireEvent.click(summary(2));
    expect([expanded(1), expanded(2)]).toEqual(['false', 'true']);
  });

  it('opens two stages at once once the toggle is on, and the preview follows the last one', () => {
    renderStatefulTab(twoStages);
    fireEvent.click(toggle());
    fireEvent.click(summary(1));
    fireEvent.click(summary(2));
    expect([expanded(1), expanded(2)]).toEqual(['true', 'true']);
    expect(previewHeading()).toMatch(/^Stage 2 output/);
  });

  it('turning it on seeds the selected stage, and off collapses to the selected one', () => {
    renderStatefulTab({ ...twoStages, activeStageId: 2 });
    fireEvent.click(toggle());
    expect([expanded(1), expanded(2)]).toEqual(['false', 'true']);
    fireEvent.click(summary(1));
    expect([expanded(1), expanded(2)]).toEqual(['true', 'true']);
    fireEvent.click(toggle());
    expect([expanded(1), expanded(2)]).toEqual(['true', 'false']);
  });

  it('patches the toggle and the open stages into the tab state', () => {
    const onPatch = vi.fn();
    render(
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={{ ...twoStages, activeStageId: 1 }}
          darkMode={false}
          sourceCount={42}
          onPatch={onPatch}
        />
      </DarkCtx.Provider>,
    );
    fireEvent.click(toggle());
    expect(onPatch).toHaveBeenCalledWith({ multiOpen: true, openStageIds: [1] });
  });

  it('removing an open stage leaves the others open, and a stage added afterwards opens', async () => {
    renderStatefulTab(twoStages);
    fireEvent.click(toggle());
    fireEvent.click(summary(1));
    fireEvent.click(summary(2));
    await deleteStage(2);
    expect(expanded(1)).toBe('true');
    fireEvent.click(screen.getAllByRole('button', { name: /Add stage/ }).at(-1)!);
    fireEvent.click(await screen.findByRole('option', { name: /\$sort/ }));
    expect([expanded(1), expanded(2)]).toEqual(['true', 'true']);
  });
});

describe('AggregationTab — selection drives the preview (A01 §9.4)', () => {
  const ran: AggregationTabState = {
    ...twoStages,
    lastRun: {
      rows: [{ _id: 'final' }],
      durationMs: 4,
      ranAt: '2026-01-01T00:00:00.000Z',
      stageCounts: { 1: 10, 2: 3 },
      stageSamples: { 2: [{ _id: 'grouped' }] },
    },
  };

  it('a selected stage that has been run up to shows its output, and Output shows the full run, with no run', () => {
    const run = vi.fn();
    const previewUpToStage = vi.fn();
    installAtelierMock({ agg: { run, previewUpToStage } as never });
    renderStatefulTab(ran);
    expect(previewHeading()).toMatch(/^Full aggregation/);

    fireEvent.click(summary(2));
    expect(previewHeading()).toMatch(/^Stage 2 output · \$group · first 1 of 3 docs · unordered/);
    const preview = screen.getByRole('region', { name: 'Preview' });
    expect(preview.textContent).toContain('grouped');
    expect(preview.textContent).not.toContain('final');

    fireEvent.click(screen.getByRole('button', { name: /^Output/ }));
    expect(previewHeading()).toMatch(/^Full aggregation · 1 docs/);
    expect(preview.textContent).toContain('final');

    expect(run).not.toHaveBeenCalled();
    expect(previewUpToStage).not.toHaveBeenCalled();
  });

  it('a stage never run offers Run up to this stage, which fills the preview', async () => {
    const previewUpToStage = vi.fn<IpcApi['agg']['previewUpToStage']>(async () => ({
      stageId: 1,
      sample: [{ _id: 'first-stage' }],
      count: 1,
    }));
    installAtelierMock({ agg: { previewUpToStage } });
    renderStatefulTab(ran);

    fireEvent.click(summary(1));
    expect(screen.getByText('This stage has not been run yet')).toBeTruthy();
    expect(previewUpToStage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));

    await waitFor(() => expect(screen.getByRole('region', { name: 'Preview' }).textContent).toContain('first-stage'));
    expect(previewUpToStage).toHaveBeenCalledTimes(1);
    expect(previewUpToStage.mock.calls[0]![0].stages.map((s) => s.id)).toEqual([1]);
  });

  it('the selected card is the one activeStageId names, so it survives a remount', () => {
    renderStatefulTab({ ...ran, activeStageId: 2 });
    expect(summary(2).getAttribute('aria-expanded')).toBe('true');
    expect(summary(1).getAttribute('aria-expanded')).toBe('false');
    expect(previewHeading()).toMatch(/^Stage 2/);
  });

  it('each card shows its count, as the outline did', () => {
    renderTab(ran);
    expect(screen.getByRole('group', { name: 'Stage 1: $match' }).textContent).toContain('10');
    expect(screen.getByRole('group', { name: 'Stage 2: $group' }).textContent).toContain('3');
  });
});

describe('AggregationTab — Run unavailable says why (A01 §9.2, §9.5)', () => {
  it('an empty pipeline: Run stays hoverable, its tooltip and the preview say "Add a stage to run"', async () => {
    const run = vi.fn();
    installAtelierMock({ agg: { run } as never });
    renderTab();

    const runButton = screen.getByRole('button', { name: 'Run' });
    expect(runButton.hasAttribute('disabled')).toBe(false);
    expect(runButton.getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(runButton);
    expect(run).not.toHaveBeenCalled();

    fireEvent.focus(runButton);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Add a stage to run');
    expect(within(screen.getByRole('region', { name: 'Preview' })).getByText('Add a stage to run')).toBeTruthy();
  });

  it('Explain says the same reason', async () => {
    renderTab({ ...twoStages, stages: [{ id: 1, op: '$match', body: '', enabled: true }] });
    const explain = screen.getByRole('button', { name: 'Explain' });
    expect(explain.getAttribute('aria-disabled')).toBe('true');
    fireEvent.focus(explain);
    expect((await screen.findByRole('tooltip')).textContent).toBe('Fix stage 1 to run: body is empty');
    const preview = screen.getByRole('region', { name: 'Preview' });
    expect(within(preview).getByText('Fix stage 1 to run: body is empty')).toBeTruthy();
  });

  it('a runnable pipeline: Run is plainly enabled and its tooltip names the shortcut', async () => {
    renderTab(twoStages);
    const runButton = screen.getByRole('button', { name: 'Run' });
    expect(runButton.hasAttribute('aria-disabled')).toBe(false);
    fireEvent.focus(runButton);
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/^Run the pipeline \(/);
    expect(screen.queryByTestId('run-blocked-reason')).toBeNull();
  });

  it('a starter chip adds its stage and Run becomes available', () => {
    renderStatefulTab(DEFAULT_AGGREGATION_TAB_STATE);
    fireEvent.click(screen.getByRole('button', { name: '$group' }));
    expect(screen.getByRole('group', { name: 'Stage 1: $group' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run' }).hasAttribute('aria-disabled')).toBe(false);
  });
});

// ─── Review follow-ups: previews, staleness, keys ─────────────────────────

describe('AggregationTab — a stage preview is not a run', () => {
  afterEach(() => notifications.clean());

  const preview = (sample: unknown[], count: number) =>
    vi.fn<IpcApi['agg']['previewUpToStage']>(async (input) => ({
      stageId: input.stages[input.stages.length - 1]!.id,
      sample,
      count,
    }));

  it('the next stage\'s editor offers the previous preview\'s fields until that stage is edited', async () => {
    installAtelierMock({ agg: { previewUpToStage: preview([{ city: 'p' }], 1) } });
    renderStatefulTab({
      ...DEFAULT_AGGREGATION_TAB_STATE,
      stages: [
        { id: 1, op: '$replaceRoot', body: '{ newRoot: "$address" }', enabled: true },
        { id: 2, op: '$project', body: '{ a: "$" }', enabled: true },
      ],
      activeStageId: 1,
      multiOpen: true,
      openStageIds: [1, 2],
    });
    const offered = async () => {
      const source = completionSources.get('stage-body-editor-2')!();
      const doc = '{ a: "$" }';
      const result = await source({ pos: 7, explicit: false, state: { doc: { toString: () => doc } } } as never);
      return result?.options.map((o) => o.label) ?? [];
    };
    expect(await offered()).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Preview' }).textContent).toContain('"p"'));
    expect(await offered()).toEqual(['$city']);

    fireEvent.change(screen.getByTestId('stage-body-editor-1'), { target: { value: '{ newRoot: "$other" }' } });
    await waitFor(() => expect(screen.getByTitle('Stage edited after last run')).toBeTruthy());
    expect(await offered()).toEqual([]);
  });

  it('a preview with no run before it is fresh, and leaves the Output row with nothing to show', async () => {
    installAtelierMock({ agg: { previewUpToStage: preview([{ _id: 'p' }], 1) } });
    renderStatefulTab(DEFAULT_AGGREGATION_TAB_STATE);
    fireEvent.click(screen.getByRole('button', { name: '$match' }));

    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));

    await waitFor(() => expect(screen.getByRole('region', { name: 'Preview' }).textContent).toContain('"p"'));
    expect(screen.queryByTitle('Stage edited after last run')).toBeNull();
    expect(screen.getByRole('button', { name: /^Output/ }).textContent).toBe('Output');

    fireEvent.click(screen.getByRole('button', { name: /^Output/ }));
    expect(screen.getByText('Run the pipeline to see output')).toBeTruthy();
    expect(screen.queryByText('The pipeline returned no documents')).toBeNull();
  });

  it('after a run, editing stage 2 and previewing it again reads fresh', async () => {
    installAtelierMock({
      agg: {
        run: (async () => ({
          rows: [{ _id: 'r' }],
          durationMs: 1,
          stageCounts: { 1: 2, 2: 1 },
          stageSamples: { 1: [{ _id: 'a' }], 2: [{ _id: 'r' }] },
          hasMore: false,
        })) as never,
        previewUpToStage: preview([{ _id: 'again' }], 1),
      },
    });
    renderStatefulTab({ ...twoStages, activeStageId: 2 });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(previewHeading()).toMatch(/^Stage 2 output · \$group · 1 docs · unordered$/));

    fireEvent.change(screen.getByTestId('stage-body-editor-2'), { target: { value: '{"_id": "$b"}' } });
    await waitFor(() => expect(screen.getByTitle('Stage edited after last run')).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Refresh preview' }));
    await waitFor(() => expect(screen.getByRole('region', { name: 'Preview' }).textContent).toContain('again'));
    expect(screen.queryByTitle('Stage edited after last run')).toBeNull();
  });

  it('editing stage 1 after a run makes stage 2 read stale too', async () => {
    installAtelierMock({
      agg: {
        run: (async () => ({
          rows: [{ _id: 'r' }],
          durationMs: 1,
          stageCounts: { 1: 2, 2: 1 },
          stageSamples: { 1: [{ _id: 'a' }], 2: [{ _id: 'r' }] },
          hasMore: false,
        })) as never,
      },
    });
    renderStatefulTab({ ...twoStages, activeStageId: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    await waitFor(() => expect(previewHeading()).toMatch(/^Stage 1 output · \$match · first 1 of 2 docs$/));

    fireEvent.change(screen.getByTestId('stage-body-editor-1'), { target: { value: '{"a": 1}' } });

    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Stage 2: $group' }).textContent).toContain('⚠'),
    );
  });
});

describe('AggregationTab — a late preview never overwrites a newer result (#778)', () => {
  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((res) => {
      resolve = res;
    });
    return { promise, resolve };
  }

  it('a preview that lands after a Run leaves the Run’s output in place', async () => {
    const late = deferred<AggStagePreview>();
    installAtelierMock({
      agg: {
        previewUpToStage: () => late.promise,
        run: (async () => ({
          rows: [{ _id: 'from-run' }],
          durationMs: 1,
          stageCounts: { 1: 1, 2: 1 },
          stageSamples: { 1: [], 2: [] },
          hasMore: false,
        })) as never,
      },
    });
    renderStatefulTab({ ...twoStages, activeStageId: 1 });

    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));
    fireEvent.click(screen.getByRole('button', { name: /^Output/ }));
    await waitFor(() => expect(previewHeading()).toMatch(/^Full aggregation · 1 docs/));

    await act(async () => late.resolve({ stageId: 1, sample: [{ _id: 'stale-preview' }], count: 9 }));

    expect(previewHeading()).toMatch(/^Full aggregation · 1 docs/);
    expect(screen.getByRole('region', { name: 'Preview' }).textContent).toContain('from-run');
    expect(screen.getByRole('group', { name: 'Stage 1: $match' }).textContent).not.toContain('9');
  });

  it('a preview that lands after the tab changed is dropped', async () => {
    const late = deferred<AggStagePreview>();
    installAtelierMock({ agg: { previewUpToStage: () => late.promise } });
    const onPatch = vi.fn();
    const props = {
      connectionId: 'c1',
      dbName: 'app',
      darkMode: false,
      sourceCount: 1,
      onPatch,
    };
    const state = { ...twoStages, activeStageId: 1 };
    const { rerender } = render(<AggregationTab {...props} collection="orders" tabId="a" state={state} />);
    fireEvent.click(screen.getByRole('button', { name: 'Run up to this stage' }));

    rerender(<AggregationTab {...props} collection="users" tabId="b" state={state} />);
    await act(async () => late.resolve({ stageId: 1, sample: [{ _id: 'from-tab-a' }], count: 1 }));

    expect(screen.getByRole('region', { name: 'Preview' }).textContent).not.toContain('from-tab-a');
    expect(onPatch.mock.calls.some(([p]) => 'lastRun' in (p as object))).toBe(false);
  });
});

describe('AggregationTab — keys', () => {
  afterEach(() => notifications.clean());

  it('⇧⌘↵ runs up to the selected stage with focus outside its editor', async () => {
    const previewUpToStage = vi.fn<IpcApi['agg']['previewUpToStage']>(async () => ({ stageId: 2, sample: [], count: 0 }));
    installAtelierMock({ agg: { previewUpToStage } });
    renderStatefulTab({ ...twoStages, activeStageId: 2 });
    summary(2).focus();

    fireEvent.keyDown(summary(2), { key: 'Enter', metaKey: true, shiftKey: true });

    await waitFor(() => expect(previewUpToStage).toHaveBeenCalledTimes(1));
    expect(previewUpToStage.mock.calls[0]![0].stages.map((s) => s.id)).toEqual([1, 2]);
  });

  it('⇧⌘↵ in the stage editor runs once, not twice', async () => {
    const previewUpToStage = vi.fn<IpcApi['agg']['previewUpToStage']>(async () => ({ stageId: 1, sample: [], count: 0 }));
    installAtelierMock({ agg: { previewUpToStage } });
    renderStatefulTab({ ...twoStages, activeStageId: 1 });

    fireEvent.keyDown(screen.getByTestId('stage-body-editor-1'), { key: 'Enter', metaKey: true, shiftKey: true });

    await waitFor(() => expect(previewUpToStage).toHaveBeenCalled());
    expect(previewUpToStage).toHaveBeenCalledTimes(1);
  });

  it('⇧⌘↵ with Output selected runs nothing', () => {
    const previewUpToStage = vi.fn();
    installAtelierMock({ agg: { previewUpToStage } as never });
    renderStatefulTab(twoStages);
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, shiftKey: true });
    expect(previewUpToStage).not.toHaveBeenCalled();
  });

  it('⌘↵ and ⌘E on a pipeline that cannot run say why', async () => {
    renderTab();
    // The preview column already states it once; the key adds a notice.
    const shown = () => screen.getAllByText('Add a stage to run').length;
    expect(shown()).toBe(1);
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(shown()).toBe(2));
    act(() => notifications.clean());
    await waitFor(() => expect(shown()).toBe(1));
    fireEvent.keyDown(window, { key: 'e', metaKey: true });
    await waitFor(() => expect(shown()).toBe(2));
  });
});

describe('AggregationTab — the stages divider drag', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('starts without selecting text, and an unmount mid-drag leaves no window listener', () => {
    stubNarrowWindow(false);
    const remove = vi.spyOn(window, 'removeEventListener');
    const { unmount } = renderTab(twoStages);
    const divider = screen.getByRole('separator', { name: 'Resize stages column' });

    const notPrevented = fireEvent.mouseDown(divider, { clientX: 100 });
    expect(notPrevented).toBe(false);

    unmount();
    expect(remove.mock.calls.map(([type]) => type)).toEqual(expect.arrayContaining(['mousemove', 'mouseup']));
  });
});
