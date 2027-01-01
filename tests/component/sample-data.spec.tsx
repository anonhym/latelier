// The empty server's offer, its confirmation and the palette's way to both
// (W01 §14.7.1), against a real mounted `<Workspace/>`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import Workspace from '../../src/pages/Workspace';
import { CommandPaletteRoot, usePaletteApi, _resetPaletteStoreForTests } from '../../src/commands/CommandPalette';
import { PaletteContextProvider } from '../../src/commands/PaletteContext';
import { onCollectionChanged } from '../../src/state/collectionChanges';
import { commandRegistry } from '../../src/commands/registry';
import { collectionTabFixture, connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { CollectionTab, ConnectionSummary, ImportReport } from '@shared/types';

const SYSTEM = ['admin', 'config', 'local'];

function ToggleButton() {
  const palette = usePaletteApi();
  return <button onClick={palette.toggle}>toggle</button>;
}

/** A server that remembers what is written to it. `full: false`: a user who may not list every database. */
function mount(
  opts: {
    dbs?: Record<string, string[]>;
    full?: boolean;
    conn?: Partial<ConnectionSummary>;
    tabs?: CollectionTab[];
    listDatabases?: () => Promise<never>;
    insertMany?: (input: { collection: string }) => Promise<never>;
    find?: () => Promise<{ documents: never[]; durationMs: number; hasMore: boolean }>;
  } = {},
) {
  const dbs: Record<string, string[]> = structuredClone(opts.dbs ?? {});
  const add = (dbName: string, name: string) => {
    dbs[dbName] = [...(dbs[dbName] ?? []), name];
  };
  const listDatabases = vi.fn(async ({ includeSystem }: { includeSystem?: boolean }) => {
    if (opts.listDatabases) await opts.listDatabases();
    const system = includeSystem && opts.full !== false ? SYSTEM : [];
    return [...system, ...Object.keys(dbs)].map((name) => ({ name, empty: false }));
  });
  const insertMany = vi.fn(async (input: { dbName: string; collection: string; docsJson: string }) => {
    if (opts.insertMany) {
      await opts.insertMany(input);
    }
    add(input.dbName, input.collection);
    const count = (JSON.parse(input.docsJson) as unknown[]).length;
    return { insertedCount: count, insertedIds: [] };
  });
  const create = vi.fn(async (input: { dbName: string; collection: string }) => {
    add(input.dbName, input.collection);
    return undefined as never;
  });
  const importFile = vi.fn(
    async (): Promise<ImportReport> => ({
      fileName: 'people.json', format: 'json', inserted: 2, failed: 0, errors: [], errorsTruncated: false, cancelled: false,
    }) as ImportReport,
  );
  installAtelierMock({
    conn: {
      list: async () => [
        connectionFixture({ id: 'c1', name: 'Local', host: 'localhost', port: 27018, status: 'connected', ...opts.conn }),
      ],
    },
    tabs: { list: async () => opts.tabs ?? [] },
    meta: {
      listDatabases: listDatabases as never,
      listCollections: (async ({ dbName }: { dbName: string }) =>
        (dbs[dbName] ?? []).map((name) => ({ name, type: 'collection', capped: false }))) as never,
    },
    doc: { insertMany: insertMany as never },
    ...(opts.find ? { query: { find: opts.find, count: async () => ({ count: 0 }) } } : {}),
    collection: { create: create as never },
    app: { pickFile: async () => ({ path: '/tmp/people.json' }) },
    data: { import: importFile as never },
  });
  render(
    <MemoryRouter initialEntries={['/workspace']}>
      <PaletteContextProvider>
        <CommandPaletteRoot>
          <Workspace />
          <ToggleButton />
        </CommandPaletteRoot>
      </PaletteContextProvider>
    </MemoryRouter>,
  );
  return { listDatabases, insertMany, create, importFile };
}

const offer = () => screen.queryByRole('button', { name: 'Add sample data…' });
const dialog = () => screen.findByRole('dialog', { name: 'Add sample data to Local?' });
const rows = async () =>
  within(await screen.findByRole('list', { name: 'Collections' }))
    .getAllByRole('button')
    .map((b) => b.textContent);

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  commandRegistry._resetForTests();
  _resetPaletteStoreForTests();
  vi.restoreAllMocks();
});

describe('a server with no database yet (W01 §14.7.1, #38)', () => {
  it('says so, and writes nothing before the confirmation, which names the Connection and the host', async () => {
    const { insertMany } = mount();

    await userEvent.click(await screen.findByRole('button', { name: 'Add sample data…' }));
    expect(screen.getByText('There are no databases on this server yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Search collections \(/ })).toBeNull();

    const text = (await dialog()).textContent;
    expect(text).toContain('localhost:27018');
    expect(text).toContain('3 collections and 580 documents');

    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(insertMany).not.toHaveBeenCalled();
    expect(offer()).toBeTruthy();
  });

  it('adds the data, lists it in the offer’s place, and puts focus on the first collection', async () => {
    const { insertMany } = mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Add sample data…' }));
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));

    expect(await rows()).toEqual(['latelier_sample.customers', 'latelier_sample.orders', 'latelier_sample.products']);
    expect(insertMany.mock.calls.map(([i]) => i.collection)).toEqual(['customers', 'products', 'orders']);
    expect(await screen.findByText('latelier_sample added: 50 customers, 30 products and 500 orders')).toBeTruthy();
    expect(offer()).toBeNull();
    // Its branch is open in the navigator too.
    expect(await screen.findByTestId('nav-coll-latelier_sample-orders')).toBeTruthy();
    await waitFor(() => expect(document.activeElement?.textContent).toBe('latelier_sample.customers'));
  });

  it('keeps the dialog up on a failure, names what landed, and offers no second try', async () => {
    mount({
      insertMany: async ({ collection }) => {
        if (collection === 'orders') throw { code: 'MONGO', message: 'disk full', details: { insertedCount: 12 } };
        return undefined as never;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Add sample data…' }));
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));

    const alert = await within(await dialog()).findByRole('alert');
    expect(alert.textContent).toContain('disk full');
    expect(alert.textContent).toContain('latelier_sample now holds 50 customers, 30 products and 12 orders.');
    expect(within(await dialog()).queryByRole('button', { name: 'Add sample data' })).toBeNull();
    // What did land is listed behind it.
    await userEvent.click(within(await dialog()).getByText('Close'));
    expect(await rows()).toContain('latelier_sample.customers');
  });

  it('lets a failure that wrote nothing be tried again', async () => {
    let fail = true;
    const { insertMany } = mount({
      insertMany: async () => {
        if (fail) throw { code: 'UNAUTHORIZED', message: 'not authorized' };
        return undefined as never;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Add sample data…' }));
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));
    expect((await within(await dialog()).findByRole('alert')).textContent).toContain('Nothing was written.');

    fail = false;
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));
    await waitFor(() => expect(insertMany).toHaveBeenCalledTimes(4));
    expect(await rows()).toHaveLength(3);
  });

  it.each([
    ['holds a database', { dbs: { shop: ['orders'] } }],
    ['is Read-Only', { conn: { readOnly: true } }],
    ['does not list its databases to this user', { full: false }],
    [
      'could not be asked',
      {
        listDatabases: async () => {
          throw { code: 'NETWORK', message: 'lost' };
        },
      },
    ],
  ] as [string, Parameters<typeof mount>[0]][])('offers nothing when the server %s', async (_case, opts) => {
    const { listDatabases } = mount(opts);
    await screen.findByText('Local is connected');
    await waitFor(() => expect(listDatabases).toHaveBeenCalled());
    // Long enough for the navigator's one retry on an empty listing, and the whole listing after it.
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));

    expect(offer()).toBeNull();
    expect(screen.queryByText('There are no databases on this server yet.')).toBeNull();
  });

  it('creates a collection, then lists it', async () => {
    const { create } = mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Create a collection' }));
    const drawer = await screen.findByRole('dialog', { name: 'New collection' });
    fireEvent.change(within(drawer).getByLabelText('Database name'), { target: { value: 'shop' } });
    fireEvent.change(within(drawer).getByLabelText('Collection name'), { target: { value: 'orders' } });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create collection' }));

    await waitFor(() => expect(create).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1', dbName: 'shop', collection: 'orders' })));
    expect(await rows()).toEqual(['shop.orders']);
    expect(screen.queryByRole('dialog', { name: /^Import into/ })).toBeNull();
  });

  it('imports a file into a collection it has you name first', async () => {
    const { importFile } = mount();
    await userEvent.click(await screen.findByRole('button', { name: 'Import a file' }));
    const drawer = await screen.findByRole('dialog', { name: 'New collection' });
    expect(drawer.textContent).toContain('Name a new one for it, then choose the file.');
    fireEvent.change(within(drawer).getByLabelText('Database name'), { target: { value: 'crm' } });
    fireEvent.change(within(drawer).getByLabelText('Collection name'), { target: { value: 'people' } });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create collection' }));

    const importer = await screen.findByRole('dialog', { name: 'Import into "people"' });
    await userEvent.click(within(importer).getByRole('button', { name: /choose/i }));
    await waitFor(() => expect(importFile).toHaveBeenCalledWith(expect.objectContaining({ connectionId: 'c1', dbName: 'crm', collection: 'people' })));
  });
});

describe('the palette’s Add sample data… (W01 §14.7.1, #38)', () => {
  const find = async () => {
    fireEvent.click(screen.getByText('toggle'));
    fireEvent.change(screen.getByLabelText('Search commands'), { target: { value: 'add sample data' } });
    return screen.queryAllByRole('option').find((o) => o.textContent?.includes('Add sample data…'));
  };
  const tab = collectionTabFixture({ id: 't1', connectionId: 'c1', dbName: 'shop', collection: 'orders', isActive: true });

  it('opens the confirmation on the focused Connection, other databases or not', async () => {
    const { insertMany } = mount({ dbs: { shop: ['orders'] }, tabs: [tab] });
    await screen.findByTestId('nav-coll-shop-orders');

    fireEvent.click((await find())!);
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));

    await waitFor(() => expect(insertMany).toHaveBeenCalledTimes(3));
    expect(await screen.findByTestId('nav-coll-latelier_sample-orders')).toBeTruthy();
  });

  it('refreshes a tab left open on a sample collection that was dropped', async () => {
    const findDocs = vi.fn(async () => ({ documents: [], durationMs: 1, hasMore: false }));
    const stale = collectionTabFixture({ id: 't1', connectionId: 'c1', dbName: 'latelier_sample', collection: 'orders', isActive: true });
    mount({ dbs: { shop: ['orders'] }, tabs: [stale], find: findDocs });
    await waitFor(() => expect(findDocs).toHaveBeenCalledTimes(1));
    const changed: string[] = [];
    const stop = onCollectionChanged((c) => changed.push(`${c.connectionId} ${c.dbName}.${c.collection}`));

    fireEvent.click((await find())!);
    await userEvent.click(within(await dialog()).getByRole('button', { name: 'Add sample data' }));

    await waitFor(() => expect(findDocs).toHaveBeenCalledTimes(2));
    stop();
    expect(changed).toEqual(['c1 latelier_sample.customers', 'c1 latelier_sample.products', 'c1 latelier_sample.orders']);
  });

  it('is greyed, with the reason, once the database exists', async () => {
    mount({ dbs: { latelier_sample: ['orders'] } });
    await screen.findByRole('list', { name: 'Collections' });

    const row = (await find())!;
    expect(row.textContent).toContain('latelier_sample already exists on this server');
    fireEvent.click(row);
    expect(screen.queryByRole('dialog', { name: 'Add sample data to Local?' })).toBeNull();
  });

  it('is absent on a Read-Only Connection', async () => {
    mount({ dbs: { shop: ['orders'] }, conn: { readOnly: true } });
    await screen.findByRole('list', { name: 'Collections' });

    expect(await find()).toBeUndefined();
  });
});
