// A Revert of a rename asks the Workspace to move its open tabs back (#1090).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { render, screen, waitFor } from '../helpers/render';
import Workspace from '../../src/pages/Workspace';
import { installAtelierMock, multiConnectionMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { retargetTabs } from '../../src/pages/Workspace/undoStore';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

async function mount() {
  const state = {
    view: 'Tree' as const,
    builder: { projection: [], sort: '', limit: '' },
    queryRaw: '{}',
    page: 0,
    pageSize: 50,
    activeBuilderTab: 'Builder' as const,
    lastRun: { documents: [], durationMs: 1, ranAt: '2026-08-01T12:00:00.000Z' },
  };
  const mock = multiConnectionMock({
    connections: [{ id: 'c1', name: 'Prod' }],
    tabs: [{ dbName: 'shop', collection: 'orders_new', isActive: true, state }],
  });
  let rows = await mock.tabs!.list!();
  const collectionRenamed = vi.fn(async ({ newCollection }: { newCollection: string }) => {
    rows = rows.map((t) => (t.kind === 'collection' ? { ...t, collection: newCollection } : t));
    return {};
  });
  const find = vi.fn(async () => ({ documents: [{ _id: '1' }], durationMs: 1, hasMore: false }));
  installAtelierMock({
    ...mock,
    tabs: { ...mock.tabs, list: async () => rows, collectionRenamed: collectionRenamed as never },
    query: { find },
  });
  render(
    <MemoryRouter initialEntries={['/workspace']}>
      <Workspace />
    </MemoryRouter>,
  );
  await screen.findByRole('tab', { name: /^orders_new/ });
  find.mockClear();
  return { find, collectionRenamed };
}

describe('retargetTabs with the Workspace open', () => {
  it('moves the tab to the restored name and runs it there', async () => {
    const { find, collectionRenamed } = await mount();

    await act(() => retargetTabs({ connectionId: 'c1', dbName: 'shop', collection: 'orders_new' }, 'orders'));

    expect(collectionRenamed).toHaveBeenCalledExactlyOnceWith({
      connectionId: 'c1',
      dbName: 'shop',
      oldCollection: 'orders_new',
      newCollection: 'orders',
    });
    await screen.findByRole('tab', { name: /^orders(?!_)/ });
    await waitFor(() => expect(find).toHaveBeenCalled());
    expect((find.mock.calls as unknown as [{ collection: string }][]).map((c) => c[0].collection)).toEqual(['orders']);
  });

  it('runs nothing when the tab could not be moved', async () => {
    const { find, collectionRenamed } = await mount();
    collectionRenamed.mockRejectedValueOnce({ code: 'DB_ERROR', message: 'locked' });

    await act(() => retargetTabs({ connectionId: 'c1', dbName: 'shop', collection: 'orders_new' }, 'orders'));

    expect(screen.getByRole('tab', { name: /^orders_new/ })).toBeTruthy();
    expect(find).not.toHaveBeenCalled();
  });
});
