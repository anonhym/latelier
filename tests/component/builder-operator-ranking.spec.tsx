// Ranking the operator list by use (W04 §11), through the real drawer.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { screen, waitFor, fireEvent, within } from '../helpers/render';
import { mountBuilder } from '../helpers/builderMount';
import { uninstallAtelierMock } from '../helpers/atelierMock';
import { resetBuilderPrefs } from '../../src/state/builderPrefs';
import type { IpcApi } from '@shared/ipc';

afterEach(() => {
  uninstallAtelierMock();
  resetBuilderPrefs();
  vi.restoreAllMocks();
});

async function mount(stored: Record<string, unknown>) {
  const set = vi.fn(async (_k: string, v: unknown) => v);
  const get = vi.fn(async (key: string) =>
    key === 'ui.workspace.builderCollapsed' ? false : (stored[key] ?? null),
  );
  await mountBuilder('{}', {
    prefs: { get: get as unknown as IpcApi['prefs']['get'], set: set as unknown as IpcApi['prefs']['set'] },
  });
  fireEvent.click(await screen.findByRole('button', { name: 'Add condition' }));
  await waitFor(() => expect(get).toHaveBeenCalledWith('ui.builder.operatorPicks'));
  return set;
}

/** Opens the unfiltered list on the blank operator box and reads its names. */
async function openList() {
  const box = screen.getByPlaceholderText('$op');
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value: '' } });
  const list = await screen.findByRole('listbox', { name: 'Operator suggestions' });
  return { list, names: () => within(list).getAllByTestId('operator-name').map((n) => n.textContent) };
}

describe('operator list ranking', () => {
  it('lists the most picked operator first in its group', async () => {
    await mount({ 'ui.builder.operatorPicks': { $lt: 3 } });
    const { names } = await openList();
    expect(names()[0]).toBe('$lt');
  });

  it('adds a pick to the stored counts', async () => {
    const set = await mount({ 'ui.builder.operatorPicks': { $lt: 3 } });
    const { list } = await openList();

    fireEvent.click(within(list).getByText('$gt'));

    await waitFor(() => expect(set).toHaveBeenCalledWith('ui.builder.operatorPicks', { $lt: 3, $gt: 1 }));
  });

  it('keeps the catalog order and counts nothing while the setting is off', async () => {
    const set = await mount({ 'ui.builder.rankOperators': false, 'ui.builder.operatorPicks': { $lt: 3 } });
    const { list, names } = await openList();
    expect(names()[0]).toBe('$eq');

    fireEvent.click(within(list).getByText('$gt'));

    await waitFor(() => expect((screen.getByPlaceholderText('$op') as HTMLInputElement).value).toBe('>'));
    expect(set.mock.calls.filter(([k]) => k === 'ui.builder.operatorPicks')).toEqual([]);
  });
});
