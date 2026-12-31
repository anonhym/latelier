import { describe, it, expect, afterEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import Workspace from '../../src/pages/Workspace';
import { CommandPaletteRoot, usePaletteApi, _resetPaletteStoreForTests } from '../../src/commands/CommandPalette';
import { PaletteContextProvider } from '../../src/commands/PaletteContext';
import { commandRegistry } from '../../src/commands/registry';
import { HintsProvider } from '../../src/hints/HintsProvider';
import { HINT_REGISTRY } from '../../src/hints/registry';
import { installAtelierMock, uninstallAtelierMock, connectionFixture } from '../helpers/atelierMock';
import type { IpcApi } from '@shared/ipc';
import type { CollectionTab, EffectiveReferenceRule, FeatureHintDismissalState } from '@shared/types';

const NOW = '2026-08-01T12:00:00.000Z';
const HINTS_KEY = 'ui.hints.dismissed';
const HINT = HINT_REGISTRY['refs.configure'].title;
// Hints wait out a start-up pause before any of them shows.
const SETTLE_WAIT_MS = 1800;

const TAB: CollectionTab = {
  id: 't1',
  kind: 'collection',
  connectionId: 'c1',
  dbName: 'shop',
  collection: 'orders',
  position: 0,
  isActive: true,
  openedAt: NOW,
  pinned: false,
  state: {
    view: 'Tree',
    builder: { projection: [], sort: '', limit: '' },
    queryRaw: '{}',
    page: 0,
    pageSize: 50,
    activeBuilderTab: 'Builder',
    lastRun: { documents: [{ _id: '1', sku: 'widget', user_id: 'u1' }], durationMs: 1, ranAt: NOW },
  },
};

const RULE: EffectiveReferenceRule = {
  id: 'r1',
  owner: { connectionId: 'c1' },
  origin: 'local',
  sourceDb: 'shop',
  sourceCollection: 'orders',
  sourceField: 'user_id',
  targetDb: 'shop',
  targetCollection: 'users',
  targetField: '_id',
  projection: [],
  enabled: true,
  createdAt: NOW,
  updatedAt: NOW,
};

function ToggleButton() {
  const palette = usePaletteApi();
  return <button onClick={palette.toggle}>toggle</button>;
}

function mount(refs: Partial<IpcApi['refs']>) {
  const others = Object.keys(HINT_REGISTRY).filter((id) => id !== 'refs.configure');
  installAtelierMock({
    refs,
    tabs: { list: async () => [TAB] },
    conn: { list: async () => [connectionFixture({ id: 'c1' })] },
    prefs: {
      get: (async (key: string) =>
        key === HINTS_KEY ? ({ dismissedIds: others } as FeatureHintDismissalState) : null) as IpcApi['prefs']['get'],
    },
  });
  render(
    <MemoryRouter initialEntries={['/workspace']}>
      <HintsProvider>
        <PaletteContextProvider>
          <CommandPaletteRoot>
            <Workspace />
            <ToggleButton />
          </CommandPaletteRoot>
        </PaletteContextProvider>
      </HintsProvider>
    </MemoryRouter>,
  );
}

afterEach(() => {
  uninstallAtelierMock();
  commandRegistry._resetForTests();
  _resetPaletteStoreForTests();
  vi.restoreAllMocks();
});

describe('Workspace: the reference rules of the open Collection', () => {
  it('reads them again once when a rule is deleted in the editor', async () => {
    let rows = [RULE];
    const list = vi.fn<IpcApi['refs']['list']>(async () => rows);
    mount({
      list,
      delete: async () => {
        rows = [];
      },
    });
    await screen.findByText(/widget/);
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByText('toggle'));
    fireEvent.click(await screen.findByText('Configure references'));
    fireEvent.click(await screen.findByLabelText('Delete rule'));
    list.mockClear();
    fireEvent.click(await screen.findByLabelText('Confirm delete'));

    await waitFor(() => expect(screen.queryByLabelText('Confirm delete')).toBeNull());
    await act(async () => {});
    // The editor's own list, and one read for the tab.
    expect(list).toHaveBeenCalledTimes(2);
  });

  it('offers to configure the first rule only once it knows there is none', async () => {
    let answer!: (rows: EffectiveReferenceRule[]) => void;
    mount({ list: () => new Promise((res) => { answer = res; }) });
    await screen.findByText(/widget/);
    await act(() => new Promise((r) => setTimeout(r, SETTLE_WAIT_MS)));
    expect(screen.queryByRole('dialog', { name: HINT })).toBeNull();

    await act(async () => answer([]));
    expect(await screen.findByRole('dialog', { name: HINT })).toBeTruthy();
  });

  it('does not offer it when the rules could not be read', async () => {
    const list = vi.fn<IpcApi['refs']['list']>(async () => { throw new Error('locked'); });
    mount({ list });
    await screen.findByText(/widget/);
    await act(() => new Promise((r) => setTimeout(r, SETTLE_WAIT_MS)));
    expect(list).toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: HINT })).toBeNull();
  });
});
