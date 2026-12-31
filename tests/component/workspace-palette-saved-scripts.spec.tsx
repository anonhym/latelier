// The palette's Saved Script rows (W20 §6), against a real mounted `<Workspace/>`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import type { ConnectionRuntime, SavedQuerySummary, ScriptTab, ScriptTabState } from '@shared/types';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import Workspace from '../../src/pages/Workspace';
import { CommandPaletteRoot, usePaletteApi, _resetPaletteStoreForTests } from '../../src/commands/CommandPalette';
import { PaletteContextProvider } from '../../src/commands/PaletteContext';
import { commandRegistry } from '../../src/commands/registry';
import { _resetTabRequestsForTests, tabRequested } from '../../src/pages/Workspace/tabRequest';
import { _resetScriptRunsForTests } from '../../src/pages/Workspace/scriptRuns';
import { collectionTabFixture, connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';

const NOW = '2026-12-31T10:00:00.000Z';
const SAVED: SavedQuerySummary = {
  id: 's1', connectionId: 'c1', dbName: '', collection: '', kind: 'script', name: 'Nightly cleanup', updatedAt: NOW,
};

const linked = (over: Partial<ScriptTabState> = {}): ScriptTab => ({
  id: 'script-1', kind: 'script', connectionId: 'c1', dbName: '', collection: '', position: 1, isActive: true, openedAt: NOW, pinned: false,
  state: { title: SAVED.name, source: '1 + 1', maxTimeMs: 60_000, savedId: 's1', stored: { name: SAVED.name, source: '1 + 1', maxTimeMs: 60_000 }, ...over },
});

function Toggle() {
  const palette = usePaletteApi();
  return <button onClick={palette.toggle}>toggle</button>;
}

/** `opened` is the script tab main answers with; `open` puts it among the tabs from the start. */
async function mount({ opened = linked(), open = false } = {}) {
  const home = collectionTabFixture({ id: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders', isActive: !open });
  let rows: unknown[] = open ? [home, opened] : [home];
  const listeners = new Set<(r: ConnectionRuntime) => void>();
  const openScript = vi.fn(async () => {
    rows = [{ ...home, isActive: false }, opened];
    return opened;
  });
  const run = vi.fn(async () => ({ valueJson: '2', printBuffer: '', durationMs: 1 }));
  const del = vi.fn(async () => undefined);
  const update = vi.fn(async ({ patch }) => ({ ...SAVED, createdAt: NOW, ...patch }));
  const tabUpdate = vi.fn(async () => home);
  installAtelierMock({
    conn: { list: async () => [connectionFixture({ id: 'c1', name: 'Production' })] },
    tabs: { list: (async () => rows) as never, openScript: openScript as never, setActive: (async () => home) as never, update: tabUpdate as never },
    meta: { listDatabases: (async () => [{ name: 'shop', sizeOnDisk: 1, empty: false }]) as never, listCollections: (async () => []) as never },
    mongo: { onStatus: (cb: (r: ConnectionRuntime) => void) => { listeners.add(cb); return () => listeners.delete(cb); } },
    query: { find: (async () => ({ documents: [], durationMs: 1 })) as never },
    script: { run: run as never, cancel: async () => undefined },
    saved: {
      list: (async () => [SAVED]) as never,
      get: (async () => ({ ...SAVED, createdAt: NOW, payload: { kind: 'script', source: '1 + 1' } })) as never,
      delete: del as never,
      update: update as never,
    },
  });
  render(
    <MemoryRouter initialEntries={['/workspace']}>
      <PaletteContextProvider>
        <CommandPaletteRoot>
          <Workspace />
          <Toggle />
        </CommandPaletteRoot>
      </PaletteContextProvider>
    </MemoryRouter>,
  );
  await screen.findByRole('tab', { name: /orders/ });
  return { openScript, run, del, update, tabUpdate, emit: (r: ConnectionRuntime) => act(() => listeners.forEach((l) => l(r))) };
}

async function choose(query: string, action: string) {
  fireEvent.click(screen.getByText('toggle'));
  fireEvent.change(screen.getByLabelText('Search commands'), { target: { value: query } });
  await waitFor(() => {
    const row = screen.getAllByRole('option').find((o) => o.getAttribute('data-kind') === 'saved');
    expect(row?.textContent).toContain(action);
  });
  fireEvent.keyDown(screen.getByLabelText('Search commands'), { key: 'Enter' });
}

const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 50)); });

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  commandRegistry._resetForTests();
  _resetPaletteStoreForTests();
  _resetTabRequestsForTests();
  _resetScriptRunsForTests();
  vi.restoreAllMocks();
});

describe('Saved Script palette rows', () => {
  it('Open opens it by its id and runs nothing', async () => {
    const m = await mount();
    await choose('nightly', 'Script');
    expect(await screen.findByTestId('script-run-btn')).toBeTruthy();
    expect(m.openScript).toHaveBeenCalledWith({ connectionId: 'c1', savedId: 's1' });
    await settle();
    expect(m.run).not.toHaveBeenCalled();
  });

  it('Run opens it and runs its source', async () => {
    const m = await mount();
    await choose('run nightly', 'Run');
    await waitFor(() => expect(m.run).toHaveBeenCalledTimes(1));
    expect(m.run).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1', source: '1 + 1' }));
  });

  it('Run asks the tab’s own question before a destructive script', async () => {
    const source = 'db.orders.drop()';
    const m = await mount({ opened: linked({ source, stored: { name: SAVED.name, source, maxTimeMs: 60_000 } }) });
    await choose('run nightly', 'Run');
    const dialog = await screen.findByRole('dialog', { name: 'Run this script?' });
    await settle();
    expect(m.run).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Run anyway' }));
    await waitFor(() => expect(m.run).toHaveBeenCalledTimes(1));
  });

  it('Run shows a script open with unsaved changes instead of running them', async () => {
    const m = await mount({ opened: linked({ source: 'edited' }), open: true });
    await choose('run nightly', 'Run');
    expect(await screen.findByText(/is open with unsaved changes\. Review it, then run it\./)).toBeTruthy();
    await settle();
    expect(m.run).not.toHaveBeenCalled();
    expect(tabRequested('runScript', 'script-1')).toBe(false);
  });

  it('Run on a Connection that is not connected opens it and queues no run', async () => {
    const m = await mount();
    m.emit({ id: 'c1', status: 'disconnected' });
    await choose('run nightly', 'Run');
    expect(await screen.findByText('Connect to Production first, then run.')).toBeTruthy();
    await waitFor(() => expect(m.openScript).toHaveBeenCalled());
    await settle();
    expect(tabRequested('runScript', 'script-1')).toBe(false);
    expect(m.run).not.toHaveBeenCalled();
  });

  it('Rename… lands in the script’s own list, and the open tab takes the new name', async () => {
    const m = await mount();
    await choose('rename nightly', 'Rename…');
    const field = await screen.findByLabelText('New name for "Nightly cleanup"');
    fireEvent.change(field, { target: { value: 'Weekly cleanup' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(m.update).toHaveBeenCalledWith({ id: 's1', patch: { name: 'Weekly cleanup' } }));
    await waitFor(() => expect(screen.getByPlaceholderText<HTMLInputElement>('Script').value).toBe('Weekly cleanup'));
    expect(screen.queryByRole('img', { name: 'Unsaved changes' })).toBeNull();
  });

  it('Delete… asks, deletes, and leaves the open tab its text to save again', async () => {
    const m = await mount({ open: true });
    const save = await screen.findByTestId<HTMLButtonElement>('script-save-btn');
    expect(save.disabled).toBe(true);
    await choose('delete nightly', 'Delete…');
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Nightly cleanup"?' });
    expect(m.del).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.del).toHaveBeenCalledWith({ id: 's1' }));
    // Unlinked, it can be saved as a new script.
    await waitFor(() => expect(save.disabled).toBe(false));
    expect(screen.getByTestId('script-editor').textContent).toContain('1 + 1');
  });
});
