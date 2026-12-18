import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React from 'react';
import { act, render, screen, fireEvent, waitFor, within, renderHook, emptyWorkspaceActions, emptyWorkspaceMeta } from '../helpers/render';
import userEvent from '@testing-library/user-event';
import type { EffectiveNote } from '@shared/types';
import { DbCollectionNavigator } from '../../src/pages/Workspace/DbCollectionNavigator';
import { TableView } from '../../src/pages/Workspace/views/TableView';
import { CollectionWorkspaceProvider } from '../../src/pages/Workspace/CollectionWorkspaceProvider';
import { SuggestionPopover } from '../../src/features/fieldSuggestions/SuggestionPopover';
import { useSuggestions } from '../../src/features/fieldSuggestions/useSuggestions';
import type { FieldSource, Suggestion } from '../../src/features/fieldSuggestions/types';
import { refreshNotes, resetNotesStore } from '../../src/features/notes/notesStore';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';

function note(over: Partial<EffectiveNote> & Pick<EffectiveNote, 'dbName' | 'text'>): EffectiveNote {
  return {
    id: `n-${over.dbName}-${over.collection ?? ''}-${over.field ?? ''}`,
    owner: { connectionId: 'c1' },
    collection: '',
    field: '',
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    origin: 'local',
    ...over,
  };
}

beforeEach(() => resetNotesStore());
afterEach(() => {
  resetNotesStore();
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('Notes on the navigator', () => {
  const mount = (notes: EffectiveNote[], set = vi.fn(async () => note({ dbName: 'shop', text: 'x' })), list: () => Promise<EffectiveNote[]> = async () => notes) => {
    installAtelierMock({
      meta: {
        listDatabases: async () => [{ name: 'shop', sizeOnDisk: 1, empty: false }],
        listCollections: async () => [
          { name: 'orders', type: 'collection' as const, documentCount: 0, sizeBytes: 0, indexCount: 0, capped: false },
          { name: 'logs', type: 'collection' as const, documentCount: 0, sizeBytes: 0, indexCount: 0, capped: true },
        ],
      },
      notes: { list, set } as never,
    });
    render(
      <DbCollectionNavigator
        connectionsWithTabs={new Set()}
        connections={[connectionFixture({ id: 'c1', name: 'Prod', color: '#1A6835' })]}
        focusedConnectionId="c1"
        activeDbName="shop"
        activeCollection="orders"
        onOpenCollection={vi.fn()}
        onOpenAggregation={vi.fn()}
      />,
    );
    return set;
  };

  it('shows a Database Note and a Collection Note as the rows tooltips, after the kind of Collection', async () => {
    mount([
      note({ dbName: 'shop', text: 'The storefront.' }),
      note({ dbName: 'shop', collection: 'orders', text: 'One row per order.' }),
      note({ dbName: 'shop', collection: 'logs', text: 'Audit trail.' }),
    ]);

    await waitFor(() => expect(screen.getByTestId('nav-db-shop').getAttribute('title')).toBe('The storefront.'));
    expect((await screen.findByTestId('nav-coll-shop-orders')).getAttribute('title')).toBe('One row per order.');
    expect(screen.getByTestId('nav-coll-shop-logs').getAttribute('title')).toBe('Capped collection\nAudit trail.');
  });

  it('shows no tooltip for a hidden Override on a rendered Database or Collection', async () => {
    mount([
      note({ dbName: 'shop', text: 'Hidden db.', hidden: true }),
      note({ dbName: 'shop', collection: 'orders', text: 'Hidden coll.', hidden: true }),
    ]);
    await screen.findByTestId('nav-coll-shop-orders');
    // The list has settled once Structure-free surfaces would have read it; give the store a tick.
    await waitFor(() => expect(screen.getByTestId('nav-db-shop')).toBeTruthy());

    expect(screen.getByTestId('nav-db-shop').getAttribute('title')).toBeNull();
    expect(screen.getByTestId('nav-coll-shop-orders').getAttribute('title')).toBeNull();
  });

  it('updates a row tooltip when the Notes change and are listed again', async () => {
    let listed: EffectiveNote[] = [note({ dbName: 'shop', collection: 'orders', text: 'Before.' })];
    installAtelierMock({
      meta: {
        listDatabases: async () => [{ name: 'shop', sizeOnDisk: 1, empty: false }],
        listCollections: async () => [
          { name: 'orders', type: 'collection' as const, documentCount: 0, sizeBytes: 0, indexCount: 0, capped: false },
        ],
      },
      notes: { list: async () => listed } as never,
    });
    render(
      <DbCollectionNavigator
        connectionsWithTabs={new Set()}
        connections={[connectionFixture({ id: 'c1', name: 'Prod', color: '#1A6835' })]}
        focusedConnectionId="c1"
        activeDbName="shop"
        activeCollection="orders"
        onOpenCollection={vi.fn()}
        onOpenAggregation={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('nav-coll-shop-orders').getAttribute('title')).toBe('Before.'));

    listed = [note({ dbName: 'shop', collection: 'orders', text: 'After.' })];
    await act(async () => {
      await refreshNotes('c1');
    });

    await waitFor(() => expect(screen.getByTestId('nav-coll-shop-orders').getAttribute('title')).toBe('After.'));
  });

  it('"Edit note…" on a Database row opens a dialog that saves the Database Note', async () => {
    const set = mount([]);
    await screen.findByTestId('nav-coll-shop-orders');

    fireEvent.contextMenu(screen.getByTestId('nav-db-shop'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit note…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Note on shop' });
    const area = await within(dialog).findByRole('textbox');
    await userEvent.type(area, 'The storefront.');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(set).toHaveBeenCalledWith({ owner: { connectionId: 'c1' }, dbName: 'shop', text: 'The storefront.' }),
    );
  });

  it('"Edit note…" on a Collection row names the Collection in the dialog', async () => {
    mount([]);
    await screen.findByTestId('nav-coll-shop-orders');

    fireEvent.contextMenu(screen.getByTestId('nav-coll-shop-orders'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit note…' }));

    expect(await screen.findByRole('dialog', { name: 'Note on shop.orders' })).toBeTruthy();
  });

  it('holds the editor until the Notes are read, then opens it on the existing text', async () => {
    let release!: (n: EffectiveNote[]) => void;
    const slow = new Promise<EffectiveNote[]>((r) => (release = r));
    mount([], undefined, () => slow);
    await screen.findByTestId('nav-coll-shop-orders');
    fireEvent.contextMenu(screen.getByTestId('nav-coll-shop-orders'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit note…' }));
    await screen.findByRole('dialog', { name: 'Note on shop.orders' });
    expect(screen.queryByRole('textbox', { name: 'Note on shop.orders' })).toBeNull();

    await act(async () => release([note({ dbName: 'shop', collection: 'orders', text: 'Existing text.' })]));
    expect(((await screen.findByRole('textbox', { name: 'Note on shop.orders' })) as HTMLTextAreaElement).value).toBe('Existing text.');
  });
});

describe('Notes on the table header', () => {
  const mount = (notes: EffectiveNote[], sortable: boolean) => {
    installAtelierMock({ notes: { list: async () => notes } as never });
    render(
      <CollectionWorkspaceProvider
        state={{
          view: 'Table',
          builder: { projection: [], sort: '', limit: '' },
          queryRaw: '{}',
          page: 0,
          pageSize: 50,
          activeBuilderTab: 'Builder',
        }}
        actions={emptyWorkspaceActions()}
        meta={emptyWorkspaceMeta()}
      >
        <TableView
          documents={[{ _id: 'a', amount: 3 }]}
          onColumnResize={vi.fn()}
          onRowExpand={vi.fn()}
          onSortField={sortable ? vi.fn() : undefined}
        />
      </CollectionWorkspaceProvider>,
    );
  };

  it('appends the field Note to a sortable column header tooltip', async () => {
    mount([note({ dbName: 'app', collection: 'orders', field: 'amount', text: 'Gross, in cents.' })], true);

    // The default matcher folds the blank line, so read the exact attribute.
    await waitFor(() =>
      expect(screen.getByTitle(/Click to sort by amount/).getAttribute('title')).toBe(
        'Click to sort by amount\n\nNote: Gross, in cents.',
      ),
    );
  });

  it('uses the Note alone on a column that cannot be sorted, and ignores a hidden Note', async () => {
    mount(
      [
        note({ dbName: 'app', collection: 'orders', field: 'amount', text: 'Gross, in cents.' }),
        note({ dbName: 'app', collection: 'orders', field: '_id', text: 'Not shown.', hidden: true }),
      ],
      false,
    );

    expect(await screen.findByTitle('Note: Gross, in cents.')).toBeTruthy();
    expect(screen.queryByTitle(/Not shown/)).toBeNull();
  });
});

describe('Notes in field suggestions', () => {
  const src: FieldSource = () => [
    { kind: 'field', path: 'amount', source: 's' },
    { kind: 'field', path: 'status', source: 's' },
  ];

  it('fills a field suggestion with the field Note from the store, and leaves the others plain', async () => {
    installAtelierMock({
      notes: { list: async () => [note({ dbName: 'db', collection: 'coll', field: 'amount', text: 'Gross, in cents.' })] } as never,
    });
    const { result } = renderHook(() =>
      useSuggestions({ connectionId: 'c1', dbName: 'db', collection: 'coll' }, '', { fieldSources: [src], valueSources: [] }),
    );

    await waitFor(() => {
      const byPath = Object.fromEntries(
        result.current.items.map((i) => [(i as { path: string }).path, (i as { note?: string }).note]),
      );
      expect(byPath).toEqual({ amount: 'Gross, in cents.', status: undefined });
    });
  });

  it('ignores a hidden Override', async () => {
    const list = vi.fn(async () => [
      note({ dbName: 'db', collection: 'coll', field: 'amount', text: 'Hidden.', hidden: true }),
    ]);
    installAtelierMock({ notes: { list } as never });
    const { result } = renderHook(() =>
      useSuggestions({ connectionId: 'c1', dbName: 'db', collection: 'coll' }, '', { fieldSources: [src], valueSources: [] }),
    );

    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.items.map((i) => (i as { note?: string }).note)).toEqual([undefined, undefined]);
  });

  it('renders the Note as a muted second line with the full text in its title', () => {
    installAtelierMock();
    const items: Suggestion[] = [
      { kind: 'field', path: 'amount', source: 's', note: 'Gross, in cents.' },
      { kind: 'field', path: 'status', source: 's' },
    ];
    function Harness() {
      const ref = React.useRef<HTMLInputElement>(null);
      return (
        <div>
          <input ref={ref} />
          <SuggestionPopover items={items} anchorRef={ref} open onSelect={() => {}} onClose={() => {}} />
        </div>
      );
    }
    render(<Harness />);

    const line = screen.getByTestId('suggestion-note');
    expect(line.textContent).toBe('Gross, in cents.');
    expect(line.getAttribute('title')).toBe('Gross, in cents.');
    expect(screen.getAllByTestId('suggestion-note')).toHaveLength(1);
  });
});
