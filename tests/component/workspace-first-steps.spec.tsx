// The First steps list inside the real workspace (#38): what ticks a step, and
// what a click on one shows. Its own state is covered by first-steps.spec.tsx.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, renderHook, screen, waitFor, within, fireEvent } from '../helpers/render';
import { getDefaultZIndex } from '@mantine/core';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { SettingsModal } from '../../src/pages/SettingsModal';
import { CommandPaletteRoot, _resetPaletteStoreForTests } from '../../src/commands/CommandPalette';
import { PaletteContextProvider } from '../../src/commands/PaletteContext';
import { GlobalCommands } from '../../src/commands/GlobalCommands';
import { commandRegistry } from '../../src/commands/registry';
import { HintsProvider } from '../../src/hints/HintsProvider';
import { FirstStepsProvider } from '../../src/features/firstSteps/FirstStepsProvider';
import { useCollectionTabActions } from '../../src/pages/Workspace/useCollectionTabActions';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { IpcApi } from '@shared/ipc';
import type { CollectionTab, FirstStepsState } from '@shared/types';

const now = '2026-06-01T12:00:00.000Z';
const FRESH: FirstStepsState = { done: [], collapsed: false, hidden: false };

const TAB: CollectionTab = {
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
    builder: { projection: [], sort: '', limit: '' },
    queryRaw: '{}',
    page: 0,
    pageSize: 50,
    activeBuilderTab: 'Builder',
  },
};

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

function mock(opts: { tabs?: CollectionTab[]; find?: IpcApi['query']['find']; stored?: FirstStepsState } = {}) {
  const store = new Map<string, unknown>([['ui.firstSteps', opts.stored ?? FRESH]]);
  const find = vi.fn<IpcApi['query']['find']>(
    opts.find ?? (async () => ({ documents: [{ _id: 1, name: 'Alice' }], durationMs: 5, hasMore: false })),
  );
  installAtelierMock({
    tabs: { list: async () => opts.tabs ?? [TAB], setActive: async (id) => ({ id }), update: async () => TAB },
    conn: { list: async () => connections },
    query: { find, count: async () => ({ count: 1 }) },
    prefs: {
      get: (async (key: string) => store.get(key) ?? null) as never,
      set: (async (key: string, value: unknown) => void store.set(key, value)) as never,
    },
  });
  return { find, done: () => (store.get('ui.firstSteps') as FirstStepsState).done, store };
}

function mount(node = <Workspace />) {
  return render(
    <MemoryRouter initialEntries={['/workspace']}>
      <HintsProvider>
        <FirstStepsProvider>{node}</FirstStepsProvider>
      </HintsProvider>
    </MemoryRouter>,
  );
}

const section = async () => within(await screen.findByRole('region', { name: 'First steps' }));
const hint = () => document.querySelector<HTMLElement>('[data-feature-hint]')?.dataset.featureHint ?? null;

const setupActions = () => {
  const run = vi.fn(async () => {});
  const onUserRun = vi.fn();
  const { result } = renderHook(() =>
    useCollectionTabActions({
      activeCollectionRef: { current: TAB },
      tabs: { patchCollectionState: () => {} } as never,
      run,
      cancel: () => {},
      onUserRun,
    }),
  );
  return { run, onUserRun, go: (o?: object) => act(() => result.current.runActiveCollection(o)), actions: result.current };
};

describe('First steps in the workspace (#38)', () => {
  it('does not tick Run a query for the automatic run, and ticks it for the Run button', async () => {
    const { find, done } = mock();
    mount();
    await section();
    await waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('query-run-btn')).toHaveProperty('disabled', false));
    expect(done()).toEqual([]);

    fireEvent.click(screen.getByTestId('query-run-btn'));
    await waitFor(() => expect(done()).toEqual(['run-query']));
    expect(find).toHaveBeenCalledTimes(2);
  });

  it('does not tick Run a query when the find fails', async () => {
    let calls = 0;
    const { find, done } = mock({
      find: async () => {
        calls += 1;
        if (calls > 1) throw { code: 'MONGO_OP', message: 'bad operator' };
        return { documents: [], durationMs: 1, hasMore: false };
      },
    });
    mount();
    await section();
    await waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId('query-run-btn')).toHaveProperty('disabled', false));
    fireEvent.click(screen.getByTestId('query-run-btn'));
    expect((await screen.findAllByText(/bad operator/)).length).toBeGreaterThan(0);
    expect(done()).toEqual([]);
  });

  it('shows the Run hint when its step is clicked, though the query already ran', async () => {
    const { find } = mock();
    mount();
    const list = await section();
    await waitFor(() => expect(find).toHaveBeenCalledTimes(1));
    fireEvent.click(list.getByRole('button', { name: /^Run a query/ }));
    await waitFor(() => expect(hint()).toBe('run.execute'));
    // Under any dialog opened next, such as Settings.
    const popover = document.querySelector<HTMLElement>('[data-feature-hint]')!;
    expect(Number(popover.style.zIndex)).toBeLessThan(getDefaultZIndex('modal'));
  });

  it('points at the Aggregation tab, and its button opens it', async () => {
    mock();
    mount();
    const list = await section();
    await screen.findByRole('tab', { name: /Aggregation/ });
    fireEvent.click(list.getByRole('button', { name: 'Preview a pipeline stage' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Open Aggregation' }));
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: /Aggregation/ }).getAttribute('aria-selected')).toBe('true'),
    );
    expect(hint()).toBeNull();
  });

  it('with no collection open, a step that needs one goes to the navigator and says so', async () => {
    mock({ tabs: [] });
    mount();
    const list = await section();
    fireEvent.click(list.getByRole('button', { name: 'Follow a reference' }));
    expect(await list.findByText(/needs an open collection/)).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole('tree', { name: 'Databases and collections' }));
    expect(hint()).toBeNull();
  });
});

describe('hiding the list', () => {
  it('leaves the focus in the navigator', async () => {
    mock();
    mount();
    const list = await section();
    fireEvent.click(list.getByRole('button', { name: 'Hide first steps' }));
    expect(screen.queryByRole('region', { name: 'First steps' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('tree', { name: 'Databases and collections' }));
  });
});

describe('what counts as the user running a query', () => {
  it.each([[{ page: 2 }], [{ page: 0, pageSize: 100 }]])('not a page change: %j', (override) => {
    const { run, go } = setupActions();
    go(override);
    expect(run).toHaveBeenCalledWith(override, undefined, undefined);
  });

  it.each([[undefined], [{}], [{ queryRaw: '{}' }], [{ queryRaw: '{}', page: 0 }]])('a Run: %j', (override) => {
    const { run, onUserRun, go } = setupActions();
    go(override);
    expect(run).toHaveBeenCalledWith(override, undefined, onUserRun);
  });
});

describe('what counts as the user running a query, beside Run', () => {
  it.each(['handleSortField', 'clearActiveFilter'] as const)('%s', (name) => {
    const { run, onUserRun, actions } = setupActions();
    act(() => actions[name]('name'));
    expect(run).toHaveBeenCalledWith(expect.anything(), undefined, onUserRun);
  });
});

describe('the palette', () => {
  afterEach(() => {
    commandRegistry._resetForTests();
    _resetPaletteStoreForTests();
  });

  it('brings the list back with Show first steps', async () => {
    const { store } = mock({ stored: { done: ['run-query'], collapsed: false, hidden: true } });
    mount(
      <PaletteContextProvider>
        <CommandPaletteRoot>
          <GlobalCommands />
        </CommandPaletteRoot>
      </PaletteContextProvider>,
    );
    await waitFor(() => expect(commandRegistry.list().some((c) => c.id === 'help.first-steps')).toBe(true));
    act(() => {
      document.documentElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
    });
    fireEvent.change(screen.getByLabelText('Search commands'), { target: { value: 'first steps' } });
    fireEvent.click(await screen.findByText('Show first steps'));
    await waitFor(() => expect(store.get('ui.firstSteps')).toEqual(FRESH));
  });
});

describe('Settings, Maintenance', () => {
  it('brings the list back with every step unticked', async () => {
    const { store } = mock({ stored: { done: ['run-query'], collapsed: true, hidden: true } });
    mount(<SettingsModal initialSection="maintenance" onClose={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show first steps' }));
    expect(store.get('ui.firstSteps')).toEqual(FRESH);
    expect(await screen.findByText('First steps is back, at the bottom of the sidebar.')).toBeTruthy();
  });
});
