// The Script tab's Save, Save as… and Saved scripts list (W20 §3), over a tab
// whose state really changes: every mark here is derived from what a patch left.
import { useState } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { IpcApi } from '@shared/ipc';
import type { SavedQuery, SavedQuerySummary, ScriptTab as ScriptTabModel, ScriptTabState } from '@shared/types';
import { MantineProvider } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { mantineTheme } from '../../src/theme/mantineTheme';
import { loadScriptEditor } from '../helpers/loadScriptEditor';
import { ScriptTab } from '../../src/pages/Workspace/ScriptTab';
import { _resetScriptRunsForTests } from '../../src/pages/Workspace/scriptRuns';
import { _resetTabRequestsForTests, requestSavedRename } from '../../src/pages/Workspace/tabRequest';

const NOW = '2026-12-31T10:00:00.000Z';
const ipcError = (code: string, message = code) => Object.assign(new Error(message), { code });

const LINKED: ScriptTabState = {
  title: 'Nightly',
  source: '1 + 1',
  maxTimeMs: 60_000,
  savedId: 's1',
  stored: { name: 'Nightly', source: '1 + 1', maxTimeMs: 60_000 },
};

const ROWS: SavedQuerySummary[] = [
  { id: 's1', connectionId: 'c1', dbName: '', collection: '', kind: 'script', name: 'Nightly', updatedAt: NOW },
  { id: 's2', connectionId: 'c1', dbName: '', collection: '', kind: 'script', name: 'Reindex', description: 'after imports', updatedAt: NOW },
];

const scriptTab = (id: string, state: ScriptTabState): ScriptTabModel => ({
  id, kind: 'script', connectionId: 'c1', dbName: '', collection: '', position: 0, isActive: true, openedAt: NOW, pinned: false, state,
});

type Api = { [K in 'create' | 'update' | 'list' | 'get' | 'delete']: ReturnType<typeof vi.fn> };

function mount(states: Record<string, ScriptTabState>, over: Partial<Api> & { portals?: boolean } = {}) {
  const create = over.create ?? vi.fn(async (input) => ({ id: 'new', dbName: '', collection: '', createdAt: NOW, updatedAt: NOW, ...input }) as SavedQuery);
  const update = over.update ?? vi.fn(async ({ id, patch }) => ({ ...ROWS.find((r) => r.id === id)!, createdAt: NOW, ...patch }) as SavedQuery);
  const list = over.list ?? vi.fn(async () => ROWS);
  const get = over.get ?? vi.fn(async ({ id }) => ({ ...ROWS.find((r) => r.id === id)!, createdAt: NOW, payload: { kind: 'script', source: `// source of ${id}\ndb.a.find()` } }));
  const del = over.delete ?? vi.fn(async () => undefined);
  const run = vi.fn<IpcApi['script']['run']>(async () => ({ valueJson: '2', printBuffer: '', durationMs: 1 }));
  installAtelierMock({
    saved: { create, update, list, get, delete: del } as never,
    script: { run, cancel: async () => undefined },
  });
  const actions = { open: vi.fn(), renamed: vi.fn(), deleted: vi.fn() };
  const current: { tabs: Record<string, ScriptTabState>; show: (id: string) => void } = { tabs: states, show: () => {} };
  function Host() {
    const [tabs, setTabs] = useState(states);
    const [front, setFront] = useState(Object.keys(states)[0]!);
    current.tabs = tabs;
    current.show = setFront;
    return (
      <ScriptTab
        tab={scriptTab(front, tabs[front]!)}
        savedScripts={actions}
        onPatch={(patch) => setTabs((all) => ({ ...all, [front]: { ...all[front]!, ...patch } }))}
      />
    );
  }
  // `env="test"` draws popovers and dialogs in place; the app puts them in the body.
  render(over.portals ? <MantineProvider theme={mantineTheme}><Host /></MantineProvider> : <Host />);
  return { create, update, list, get, del, run, actions, state: (id = 'a') => current.tabs[id]!, show: (id: string) => act(() => current.show(id)) };
}

const saveButton = () => screen.getByTestId<HTMLButtonElement>('script-save-btn');
const title = () => screen.getByPlaceholderText('Script');
const mark = () => screen.queryByRole('img', { name: 'Unsaved changes' });
const retitle = (value: string) => fireEvent.change(title(), { target: { value } });
const saveDialog = () => screen.findByRole('dialog', { name: 'Save script' });
const nameField = (dialog: HTMLElement) => within(dialog).getByLabelText<HTMLInputElement>('Name *');

async function openList() {
  fireEvent.click(screen.getByRole('button', { name: 'Saved scripts' }));
  await screen.findByRole('button', { name: 'Rename "Nightly"' });
}

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  _resetScriptRunsForTests();
  _resetTabRequestsForTests();
  vi.restoreAllMocks();
});

beforeAll(loadScriptEditor);

describe('Save', () => {
  it('asks a new script for a name, stores its content without its result, and links the tab', async () => {
    const m = mount({ a: { title: 'Script 1', source: '1 + 1', dbName: ' shop ', lastResult: { valueJson: '"secret row"', printBuffer: '', durationMs: 1 } } });
    fireEvent.click(saveButton());
    const dialog = await saveDialog();
    expect(nameField(dialog).value).toBe('Script 1');
    fireEvent.change(nameField(dialog), { target: { value: ' Nightly ' } });
    fireEvent.change(within(dialog).getByLabelText('Description'), { target: { value: 'each night' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(m.state().savedId).toBe('new'));
    expect(m.create.mock.calls).toEqual([
      [{ connectionId: 'c1', kind: 'script', name: 'Nightly', payload: { kind: 'script', source: '1 + 1', dbName: 'shop', maxTimeMs: 60_000, description: 'each night' } }],
    ]);
    expect(m.state()).toMatchObject({ title: 'Nightly', stored: { name: 'Nightly', source: '1 + 1' } });
    expect(mark()).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it('keeps the dialog open on a taken name', async () => {
    const m = mount({ a: { title: 'Nightly', source: '1' } }, { create: vi.fn(async () => { throw ipcError('CONFLICT'); }) });
    fireEvent.click(saveButton());
    const dialog = await saveDialog();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect((await within(dialog).findByRole('alert')).textContent).toBe('A script named "Nightly" already exists.');
    expect(m.state().savedId).toBeUndefined();
  });

  it('is off for a blank script', () => {
    mount({ a: { title: 'Script 1', source: ' \n' } });
    expect(saveButton().disabled).toBe(true);
  });

  it('marks a linked script once it differs, and writes the change to the same Saved Script', async () => {
    const m = mount({ a: LINKED });
    expect(mark()).toBeNull();
    expect(saveButton().disabled).toBe(true);
    retitle('Weekly');
    expect(mark()).toBeTruthy();
    fireEvent.click(saveButton());
    await waitFor(() => expect(mark()).toBeNull());
    expect(m.update.mock.calls).toEqual([
      [{ id: 's1', patch: { name: 'Weekly', payload: { kind: 'script', source: '1 + 1', maxTimeMs: 60_000 } } }],
    ]);
    expect(m.state()).toMatchObject({ savedId: 's1', stored: { name: 'Weekly' } });
    expect(m.create).not.toHaveBeenCalled();
  });

  it('sends no name when the title was not edited, so it cannot undo a rename', async () => {
    const m = mount({ a: { ...LINKED, source: '2' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(m.state().stored?.source).toBe('2'));
    expect(m.update.mock.calls[0]![0].patch).not.toHaveProperty('name');
  });

  it('keeps an edit made while the save was on its way unsaved', async () => {
    let land!: () => void;
    const m = mount({ a: { ...LINKED, title: 'Weekly' } }, {
      update: vi.fn(({ patch }) => new Promise((resolve) => { land = () => resolve({ ...ROWS[0], ...patch }); })),
    });
    fireEvent.click(saveButton());
    fireEvent.click(saveButton());
    retitle('Monthly');
    await act(async () => land());
    expect(m.update).toHaveBeenCalledTimes(1);
    expect(m.state()).toMatchObject({ title: 'Monthly', stored: { name: 'Weekly' } });
    expect(mark()).toBeTruthy();
  });

  it('says a taken name and keeps the edit', async () => {
    const m = mount({ a: { ...LINKED, title: 'Reindex' } }, { update: vi.fn(async () => { throw ipcError('CONFLICT'); }) });
    fireEvent.click(saveButton());
    expect(await screen.findByText('A script named “Reindex” already exists on this connection.')).toBeTruthy();
    expect(m.state()).toMatchObject({ title: 'Reindex', savedId: 's1' });
    expect(mark()).toBeTruthy();
  });

  it('offers to save again a script deleted elsewhere, with its text intact', async () => {
    const m = mount({ a: { ...LINKED, source: '1 + 1 // mine' } }, { update: vi.fn(async () => { throw ipcError('NOT_FOUND'); }) });
    fireEvent.click(saveButton());
    const dialog = await saveDialog();
    expect(m.state()).toMatchObject({ source: '1 + 1 // mine', savedId: undefined, stored: undefined });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.state().savedId).toBe('new'));
    expect(m.create.mock.calls[0]![0]).toMatchObject({ name: 'Nightly', payload: { source: '1 + 1 // mine' } });
  });

  it('marks as saved the tab it was asked on, not the one in front when it lands', async () => {
    let land!: () => void;
    const other: ScriptTabState = { ...LINKED, title: 'Reindex', savedId: 's2', stored: { ...LINKED.stored!, name: 'Reindex' } };
    const m = mount({ a: { ...LINKED, source: '2' }, b: other }, {
      update: vi.fn(({ patch }) => new Promise((resolve) => { land = () => resolve({ ...ROWS[0], ...patch }); })),
    });
    fireEvent.click(saveButton());
    m.show('b');
    await act(async () => land());
    expect(m.state('a').stored?.source).toBe('2');
    expect(m.state('b')).toEqual(other);
  });

  it('links the tab it was asked on, not the one in front when it lands', async () => {
    let land!: () => void;
    const other: ScriptTabState = { title: 'Other', source: '9' };
    const m = mount({ a: { title: 'Script 1', source: '1' }, b: other }, {
      create: vi.fn((input) => new Promise((resolve) => { land = () => resolve({ id: 'new', ...input }); })),
    });
    fireEvent.click(saveButton());
    fireEvent.click(within(await saveDialog()).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.create).toHaveBeenCalled());
    m.show('b');
    expect(screen.queryByRole('dialog', { name: 'Save script' })).toBeNull();
    await act(async () => land());
    expect(m.state('a').savedId).toBe('new');
    expect(m.state('b')).toEqual(other);
  });
});

describe('Save as…', () => {
  it('stores a copy and moves the tab to it', async () => {
    const m = mount({ a: LINKED });
    fireEvent.click(screen.getByRole('button', { name: 'More save options' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Save as…' }));
    const dialog = await saveDialog();
    expect(nameField(dialog).value).toBe('Nightly (copy)');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.state().savedId).toBe('new'));
    expect(m.state().title).toBe('Nightly (copy)');
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe('Shortcuts', () => {
  it.each([{ metaKey: true }, { ctrlKey: true }])('⌘S saves from anywhere in the tab (%j)', async (mod) => {
    const m = mount({ a: { ...LINKED, title: 'Weekly' } });
    expect(fireEvent.keyDown(title(), { key: 's', ...mod })).toBe(false);
    await waitFor(() => expect(mark()).toBeNull());
    retitle('Monthly');
    const editor = screen.getByTestId('script-editor').querySelector('.cm-content')!;
    expect(fireEvent.keyDown(editor, { key: 's', ...mod })).toBe(false);
    await waitFor(() => expect(m.update).toHaveBeenCalledTimes(2));
  });

  it('gives the focus back where ⌘S was pressed once the script is named and saved', async () => {
    const m = mount({ a: { title: 'Script 1', source: '1 + 1' } });
    title().focus();
    fireEvent.keyDown(title(), { key: 's', metaKey: true });
    const dialog = await saveDialog();
    nameField(dialog).focus();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.state().savedId).toBe('new'));
    await waitFor(() => expect(document.activeElement).toBe(title()));
  });

  it('⌘⇧S and a plain s do nothing', () => {
    const m = mount({ a: { ...LINKED, title: 'Weekly' } });
    expect(fireEvent.keyDown(title(), { key: 'S', metaKey: true, shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(title(), { key: 's' })).toBe(true);
    expect(m.update).not.toHaveBeenCalled();
  });

  it('neither runs nor saves from inside the save dialog or the list', async () => {
    const m = mount({ a: { ...LINKED, title: 'Weekly' } }, { portals: true });
    // By label, not role: jsdom lays nothing out, so a real popover stays styled as hidden.
    fireEvent.click(screen.getByRole('button', { name: 'Saved scripts' }));
    const search = await screen.findByLabelText('Search saved scripts');
    fireEvent.keyDown(search, { key: 's', metaKey: true });
    fireEvent.keyDown(search, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'More save options' }));
    fireEvent.click(await screen.findByText('Save as…'));
    const field = await screen.findByLabelText('Name *');
    fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
    fireEvent.keyDown(field, { key: 's', metaKey: true });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(m.run).not.toHaveBeenCalled();
    expect(m.update).not.toHaveBeenCalled();
  });
});

describe('Saved scripts list', () => {
  it('lists this Connection’s scripts only, filters them, and previews the source', async () => {
    const m = mount({ a: LINKED });
    await openList();
    expect(m.list).toHaveBeenCalledWith({ connectionId: 'c1', kind: 'script' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Search saved scripts' }), { target: { value: 'imports' } });
    expect(screen.queryByRole('button', { name: 'Rename "Nightly"' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename "Reindex"' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('saved-preview').textContent).toBe('// source of s2\ndb.a.find()'));
  });

  it('opens a script and closes', async () => {
    const m = mount({ a: LINKED });
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Open "Reindex" in a new tab' }));
    expect(m.actions.open).toHaveBeenCalledWith(ROWS[1]);
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Search saved scripts' })).toBeNull());
  });

  it('renames in place', async () => {
    const m = mount({ a: LINKED });
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Rename "Reindex"' }));
    const field = screen.getByLabelText('New name for "Reindex"');
    fireEvent.change(field, { target: { value: 'Reindex all' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(m.actions.renamed).toHaveBeenCalledWith(ROWS[1], 'Reindex all'));
    expect(m.update).toHaveBeenCalledWith({ id: 's2', patch: { name: 'Reindex all' } });
  });

  it('deletes only once confirmed, and stays open for it', async () => {
    const m = mount({ a: LINKED });
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Delete "Reindex"' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Reindex"?' });
    expect(m.del).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.actions.deleted).toHaveBeenCalledWith(ROWS[1]));
    expect(m.del).toHaveBeenCalledWith({ id: 's2' });
    expect(screen.queryByRole('button', { name: 'Rename "Reindex"' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Rename "Nightly"' })).toBeTruthy();
    // Its button is gone, so the focus moves to the search box and Escape still closes the list.
    const search = screen.getByRole('textbox', { name: 'Search saved scripts' });
    expect(document.activeElement).toBe(search);
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(screen.queryByRole('textbox', { name: 'Search saved scripts' })).toBeNull();
  });

  it('keeps the script when the delete is cancelled', async () => {
    const m = mount({ a: LINKED });
    await openList();
    fireEvent.click(screen.getByRole('button', { name: 'Delete "Reindex"' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete "Reindex"?' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete "Reindex"?' })).toBeNull());
    expect(m.del).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Rename "Reindex"' })).toBeTruthy();
  });

  it('opens on the rename the palette asked for', async () => {
    mount({ a: LINKED });
    act(() => requestSavedRename('a', 's2'));
    expect((await screen.findByLabelText<HTMLInputElement>('New name for "Reindex"')).value).toBe('Reindex');
  });
});
