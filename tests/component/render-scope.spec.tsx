// What an edit is allowed to draw again (#310). Every keystroke gives the tab a
// new state object and the builder a new tree, so a row or a card that takes
// either one draws for a key pressed somewhere else. Nothing on screen tells
// that apart from the right behaviour; counting the draws does.
import React from 'react';
import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { act, render, renderHook, screen, fireEvent, waitFor } from '../helpers/render';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { StageAccordion } from '../../src/pages/Workspace/Aggregation/StageAccordion';
import { useCollectionWorkspaceScope } from '../../src/pages/Workspace/context';
import { useConnectionFamily } from '../../src/features/connections/useConnectionFamily';
import { useReferenceDrawer } from '../../src/pages/Workspace/useReferenceDrawer';
import { useReferenceRules } from '../../src/features/references/useReferenceRules';
import { installAtelierMock, uninstallAtelierMock, connectionFixture } from '../helpers/atelierMock';
import { loadScriptEditor } from '../helpers/loadScriptEditor';
import type { CollectionTab, CollectionTabState, Stage } from '@shared/types';
import type { ScriptEditorProps } from '../../src/components/ScriptEditor';

/** One entry per draw of the thing named. */
const drawn = vi.hoisted(() => ({ conditions: [] as string[], values: [] as string[], rows: 0, cells: [] as unknown[], stages: [] as string[] }));

// Drawn once by each condition row, whatever its value editor does.
vi.mock('../../src/pages/Workspace/CondValueEditor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/pages/Workspace/CondValueEditor')>();
  return {
    ...actual,
    CondValueEditor: (props: React.ComponentProps<typeof actual.CondValueEditor>) => {
      drawn.conditions.push(props.node.field);
      return React.createElement(actual.CondValueEditor, props);
    },
  };
});

// Called by each value editor as it draws, so it also sees one that draws without its row.
vi.mock('../../src/pages/Workspace/crossPaste', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/pages/Workspace/crossPaste')>();
  return {
    ...actual,
    useCrossPaste: (surface: string) => {
      const caller = React.useId();
      if (surface === 'builder') drawn.values.push(caller);
      return actual.useCrossPaste(surface);
    },
  };
});

// Drawn once by each result row, in Tree and in Table.
vi.mock('../../src/pages/Workspace/views/SelectToggle', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/pages/Workspace/views/SelectToggle')>();
  return {
    ...actual,
    SelectToggle: (props: React.ComponentProps<typeof actual.SelectToggle>) => {
      drawn.rows++;
      return React.createElement(actual.SelectToggle, props);
    },
  };
});

// Called for each value a row or a cell shows, so it also sees a cell that draws without its row.
vi.mock('../../src/utils/displayValue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/displayValue')>();
  return {
    ...actual,
    toDisplayValue: (value: unknown) => {
      drawn.cells.push(value);
      return actual.toDisplayValue(value);
    },
  };
});

// Drawn once by each stage card, with the stage's operator.
vi.mock('../../src/features/fieldSuggestions/OperatorTooltip', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/features/fieldSuggestions/OperatorTooltip')>();
  return {
    ...actual,
    OperatorTooltip: (props: React.ComponentProps<typeof actual.OperatorTooltip>) => {
      if (props.prefClass === 'stage') drawn.stages.push(props.name);
      return React.createElement(actual.OperatorTooltip, props);
    },
  };
});

vi.mock('../../src/components/ScriptEditor', () => ({
  ScriptEditor: ({ value, onChange, ariaLabel, testId }: ScriptEditorProps) => (
    <input aria-label={ariaLabel} data-testid={testId} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

beforeAll(loadScriptEditor);

function forget() {
  drawn.conditions.length = 0;
  drawn.values.length = 0;
  drawn.cells.length = 0;
  drawn.stages.length = 0;
  drawn.rows = 0;
}
beforeEach(forget);
afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const NOW = '2026-08-01T12:00:00.000Z';
const DOCS = [
  { _id: '1', sku: 'widget' },
  { _id: '2', sku: 'gadget' },
];

function tab(id: string, collection: string, state: Partial<CollectionTabState> = {}): CollectionTab {
  return {
    id,
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'shop',
    collection,
    position: 0,
    isActive: id === 't1',
    openedAt: NOW,
    pinned: false,
    state: {
      view: 'Tree',
      builder: { projection: [], sort: '', limit: '' },
      queryRaw: '{"$and":[{"a":{"$eq":"x1"}},{"b":{"$eq":"x2"}},{"c":{"$eq":"x3"}}]}',
      page: 0,
      pageSize: 50,
      activeBuilderTab: 'Builder',
      // Seeded, so the rows are there without a run.
      lastRun: { documents: DOCS, durationMs: 1, ranAt: NOW },
      ...state,
    },
  };
}

function mount(tabs: CollectionTab[]) {
  installAtelierMock({
    tabs: { list: async () => tabs, setActive: async (id) => ({ id }) },
    conn: { list: async () => [connectionFixture({ id: 'c1' })] },
  });
  return render(
    <MemoryRouter initialEntries={['/workspace']}>
      <Workspace />
    </MemoryRouter>,
  );
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

describe('typing in one condition', () => {
  it.each(['Tree', 'Table'] as const)('draws that condition and no other, and no result row (%s)', async (view) => {
    mount([tab('t1', 'orders', { view })]);
    await screen.findAllByText(/widget/);
    const box = await screen.findByDisplayValue('x2');
    await settle();
    expect(drawn.rows).toBeGreaterThan(0);
    expect(drawn.cells).toContain('widget');
    forget();

    fireEvent.change(box, { target: { value: 'x22' } });

    expect(screen.getByDisplayValue('x22')).toBeTruthy();
    expect(new Set(drawn.conditions)).toEqual(new Set(['b']));
    expect(new Set(drawn.values).size).toBe(1);
    expect(drawn.rows).toBe(0);
    expect(drawn.cells).not.toContain('widget');
  });

  it('leaves the other conditions editing the tree as it is now', async () => {
    mount([tab('t1', 'orders')]);
    fireEvent.change(await screen.findByDisplayValue('x1'), { target: { value: 'first' } });
    // This row did not draw for the edit above, and must not write it back out.
    fireEvent.change(screen.getByDisplayValue('x3'), { target: { value: 'third' } });

    expect(screen.getByDisplayValue('first')).toBeTruthy();
    expect(screen.getByDisplayValue('x2')).toBeTruthy();
    expect(screen.getByDisplayValue('third')).toBeTruthy();
  });
});

describe('editing one pipeline stage', () => {
  const noop = () => {};
  const NONE: ReadonlySet<number> = new Set();

  function Pipeline({ onMoveDown = noop }: { onMoveDown?: (index: number) => void }) {
    const [stages, setStages] = React.useState<Stage[]>([
      { id: 1, op: '$match', body: '{}', enabled: true },
      { id: 2, op: '$sort', body: '{}', enabled: true },
      { id: 3, op: '$limit', body: '5', enabled: true },
    ]);
    return (
      <>
        <button type="button" onClick={() => setStages((s) => [...s].reverse())}>Reverse</button>
        <StageAccordion
          stages={stages}
          activeId={1}
          openIds={new Set([1])}
          multiOpen={false}
          onToggleMultiOpen={noop}
          collection="orders"
          sourceCount={1}
          outputCount={null}
          outputStale={false}
          stageCounts={{}}
          staleStageIds={NONE as Set<number>}
          previewLoading={NONE as Set<number>}
          darkMode={false}
          suggestionContext={null}
          onAdd={noop}
          onToggleActive={noop}
          onSelect={noop}
          onToggleEnabled={noop}
          onChangeOp={noop}
          onBodyChange={(id, body) => setStages((all) => all.map((s) => (s.id === id ? { ...s, body } : s)))}
          onMoveUp={noop}
          onMoveDown={onMoveDown}
          onReorder={noop}
          onRemove={noop}
          onDuplicate={noop}
          onRunToStage={noop}
        />
      </>
    );
  }

  it('draws that card and no other', async () => {
    installAtelierMock();
    render(<Pipeline />);
    const body = await screen.findByDisplayValue('{}');
    await settle();
    expect(new Set(drawn.stages)).toEqual(new Set(['$match', '$sort', '$limit']));
    forget();

    fireEvent.change(body, { target: { value: '{ a: 1 }' } });

    expect(screen.getByDisplayValue('{ a: 1 }')).toBeTruthy();
    expect(new Set(drawn.stages)).toEqual(new Set(['$match']));
  });

  it('still moves a card from where it is now', async () => {
    installAtelierMock();
    const onMoveDown = vi.fn();
    render(<Pipeline onMoveDown={onMoveDown} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reverse' }));
    fireEvent.click(screen.getByRole('button', { name: 'Actions for stage 1' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Move down' }));
    expect(onMoveDown).toHaveBeenCalledExactlyOnceWith(0);
  });
});

// Both hooks sit in the Workspace itself, so a draw of theirs is a draw of the whole pane.
describe('switching to a tab on another Collection', () => {
  it('reading its reference rules draws for the switch and for the answer, not for the start of the read', async () => {
    const answers: Array<() => void> = [];
    installAtelierMock({ refs: { list: () => new Promise((res) => answers.push(() => res([]))) } });
    let draws = 0;
    const { rerender, result } = renderHook(
      ({ collection }) => {
        draws++;
        return useReferenceRules('c1', 'shop', collection);
      },
      { initialProps: { collection: 'orders' } },
    );
    await act(async () => answers[0]!());
    draws = 0;

    rerender({ collection: 'users' });
    await settle();
    expect(draws).toBe(1);
    expect(result.current.loading).toBe(true);

    await act(async () => answers[1]!());
    expect(draws).toBe(2);
    expect(result.current.loading).toBe(false);
  });

  it('restoring a reference drawer that was not open draws nothing more', async () => {
    installAtelierMock();
    const tabs = [tab('t1', 'orders'), tab('t2', 'users')];
    const patch = vi.fn();
    let draws = 0;
    const { rerender } = renderHook(
      ({ id }) => {
        draws++;
        return useReferenceDrawer(id, tabs, patch, id);
      },
      { initialProps: { id: 't1' } },
    );
    draws = 0;

    rerender({ id: 't2' });
    expect(draws).toBe(1);
  });
});

describe('reads that change nothing', () => {
  it('a Connection with no Family does not draw again when that is the answer', async () => {
    const list = vi.fn(async () => []);
    installAtelierMock({ families: { list } });
    let draws = 0;
    renderHook(() => {
      draws++;
      return useConnectionFamily('c1');
    });
    await waitFor(() => expect(list).toHaveBeenCalled());
    await settle();
    expect(draws).toBe(1);
  });

  it('Collections without rules share one index, so their rows do not draw again for a new empty one', async () => {
    installAtelierMock({ refs: { list: async () => [] } });
    const { result } = renderHook(() => useReferenceRules('c1', 'shop', 'orders'));
    const loading = result.current.byField;
    await waitFor(() => expect(result.current.loaded).toBe(true));
    expect(result.current.byField).toBe(loading);
  });
});

it('useCollectionWorkspaceScope throws a clear error outside the provider', () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect(() => renderHook(() => useCollectionWorkspaceScope())).toThrow(/useCollectionWorkspaceScope must be called inside/);
  consoleError.mockRestore();
});
