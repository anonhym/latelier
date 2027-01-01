import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '../helpers/render';
import { EditorView } from '@codemirror/view';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { AggregationTab } from '../../src/pages/Workspace/Aggregation/AggregationTab';
import { DarkCtx } from '../../src/ThemeContext';
import { applyFormatOnRun, formatOnRun, loadFormatOnRun } from '../../src/state/formatOnRun';
import type { AggregationTabState, Stage } from '@shared/types';

const KEY = 'ui.aggregation.formatOnRun';
const EMPTY: AggregationTabState = { stages: [], activeStageId: null, outputHeight: 200, outputView: 'JSON' };
const TYPED = '{"a":1,"n":9007199254740993}';
const FORMATTED = '{\n  "a": 1,\n  "n": 9007199254740993\n}';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  applyFormatOnRun(false);
});

function stage(id: number, enabled: boolean): Stage {
  return { id, op: '$match', body: TYPED, enabled };
}

async function runPipeline(stored: boolean | null, beforeRun?: () => Promise<void>) {
  const run = vi.fn<(req: { stages: Stage[] }) => Promise<unknown>>(async () => ({
    rows: [],
    durationMs: 1,
    stageCounts: {},
    stageSamples: {},
    hasMore: false,
  }));
  const get = vi.fn(async (key: string) => (key === KEY ? stored : null));
  installAtelierMock({ prefs: { get } as never, agg: { run: run as never } });
  let latest!: AggregationTabState;
  function Tab() {
    const [state, setState] = React.useState<AggregationTabState>({
      ...EMPTY,
      stages: [stage(1, true), stage(2, false)],
      activeStageId: 1,
    });
    React.useEffect(() => {
      latest = state;
    }, [state]);
    return (
      <DarkCtx.Provider value={false}>
        <AggregationTab
          connectionId="c1"
          dbName="app"
          collection="orders"
          state={state}
          darkMode={false}
          sourceCount={1}
          onPatch={(p) => setState((s) => ({ ...s, ...p }))}
        />
      </DarkCtx.Provider>
    );
  }
  loadFormatOnRun(); // App does this at boot.
  render(<Tab />);
  await waitFor(() => expect(formatOnRun()).toBe(stored === true));
  await waitFor(() => expect(get).toHaveBeenCalledWith(KEY));
  await beforeRun?.();
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  await waitFor(() => expect(latest.lastRun).toBeTruthy());
  return { sent: run.mock.calls[0]![0].stages, state: latest };
}

describe('Aggregation: format stages on run', () => {
  it('formats the enabled stages, sends them and marks the pipeline changed', async () => {
    const { sent, state } = await runPipeline(true);
    expect(sent.map((s) => s.body)).toEqual([FORMATTED, TYPED]);
    expect(state.stages.map((s) => s.body)).toEqual([FORMATTED, TYPED]);
    expect(state.dirty).toBe(true);
    // The run is not stale against the text it formatted.
    expect(screen.queryByText(/stale/i)).toBeNull();
  });

  it('shows the formatted text in an editor that is mid-edit, and blur keeps it', async () => {
    let view!: EditorView;
    const { state } = await runPipeline(true, async () => {
      const host = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('.cm-editor');
        expect(el).toBeTruthy();
        return el!;
      });
      view = EditorView.findFromDOM(host)!;
      act(() => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '{"b":2}' }, selection: { anchor: 4 } }));
    });
    const formatted = '{\n  "b": 2\n}';
    await waitFor(() => expect(view.state.doc.toString()).toBe(formatted));
    expect(view.state.selection.main.head).toBe(4);
    fireEvent.blur(view.contentDOM);
    expect(view.state.doc.toString()).toBe(formatted);
    expect(state.stages[0]!.body).toBe(formatted);
  });

  it('leaves the text alone when the setting was never turned on', async () => {
    const { sent, state } = await runPipeline(null);
    expect(sent.map((s) => s.body)).toEqual([TYPED, TYPED]);
    expect(state.dirty).toBeFalsy();
  });
});
