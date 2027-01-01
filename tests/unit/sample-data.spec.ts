import { describe, expect, it, vi } from 'vitest';
import type { DbInfo } from '@shared/ipc';
import {
  addSampleData,
  isEmptyServer,
  leftBehindText,
  SYSTEM_DBS,
  writtenText,
} from '../../src/features/sampleData/addSampleData';
import { buildSampleData, SAMPLE_DB, type SampleCollection } from '../../src/features/sampleData/sampleDataset';
import { ejsonParse } from '../../src/utils/ejson';

type Oid = { $oid: string };
const byName = (name: SampleCollection['name']) => buildSampleData().find((c) => c.name === name)!.docs;
const id = (doc: Record<string, unknown>) => (doc._id as Oid).$oid;

describe('the sample documents (#38)', () => {
  it('are 50 customers, 30 products and 500 orders, what an order points to first', () => {
    expect(buildSampleData().map(({ name, docs }) => [name, docs.length])).toEqual([
      ['customers', 50],
      ['products', 30],
      ['orders', 500],
    ]);
  });

  it('are the same every time', () => {
    expect(buildSampleData()).toEqual(buildSampleData());
  });

  it('have one valid, unique _id each, and every order resolves to a customer and a product', () => {
    const all = buildSampleData().flatMap(({ docs }) => docs.map(id));
    expect(new Set(all).size).toBe(580);
    expect(all.filter((x) => !/^[0-9a-f]{24}$/.test(x))).toEqual([]);

    const customers = new Set(byName('customers').map(id));
    const products = new Set(byName('products').map(id));
    const orders = byName('orders');
    expect(orders.filter((o) => !customers.has((o.customerId as Oid).$oid))).toEqual([]);
    expect(orders.filter((o) => !products.has((o.productId as Oid).$oid))).toEqual([]);
    // Spread out, or there is nothing to follow but one document.
    expect(new Set(orders.map((o) => (o.customerId as Oid).$oid)).size).toBeGreaterThan(40);
  });

  it('total what the product costs times the quantity', () => {
    const price = new Map(byName('products').map((p) => [id(p), Number((p.price as { $numberDecimal: string }).$numberDecimal)]));
    for (const o of byName('orders')) {
      const quantity = Number((o.quantity as { $numberInt: string }).$numberInt);
      const total = Number((o.total as { $numberDecimal: string }).$numberDecimal);
      expect(total).toBeCloseTo(price.get((o.productId as Oid).$oid)! * quantity, 2);
    }
  });

  it('are Extended JSON the app reads back as typed values', () => {
    const order = ejsonParse(JSON.stringify(byName('orders')[0])) as Record<string, unknown>;
    expect((order.customerId as { _bsontype: string })._bsontype).toBe('ObjectId');
    expect((order.total as { _bsontype: string })._bsontype).toBe('Decimal128');
    expect(order.placedAt).toBeInstanceOf(Date);
    expect((order.placedAt as Date).getUTCFullYear()).toBe(2025);
  });
});

describe('isEmptyServer (#38)', () => {
  it('is a listing of system databases and nothing else', () => {
    expect([...SYSTEM_DBS]).toEqual(['admin', 'config', 'local']);
    expect(isEmptyServer(['admin', 'config', 'local'])).toBe(true);
    expect(isEmptyServer(['admin', 'local'])).toBe(true);
    expect(isEmptyServer(['admin', 'local', 'shop'])).toBe(false);
  });

  it('is not a listing with no database at all: the user may not read it', () => {
    expect(isEmptyServer([])).toBe(false);
  });
});

const db = (name: string): DbInfo => ({ name, empty: false });
const DATA = [
  { name: 'customers', docs: [{ a: 1 }, { a: 2 }] },
  { name: 'products', docs: [{ b: 1 }] },
  { name: 'orders', docs: [{ c: 1 }, { c: 2 }, { c: 3 }] },
] as SampleCollection[];

type InsertInput = { connectionId: string; dbName: string; collection: string; docsJson: string };

function fakeApi(names: string[] | Error | object, insert?: (input: InsertInput) => Promise<{ insertedCount: number; insertedIds: unknown[] }>) {
  const listDatabases = vi.fn(async () => {
    if (!Array.isArray(names)) throw names;
    return names.map(db);
  });
  const insertMany = vi.fn(
    insert ??
      (async ({ docsJson }: InsertInput) => ({ insertedCount: (JSON.parse(docsJson) as unknown[]).length, insertedIds: [] })),
  );
  return { api: { meta: { listDatabases }, doc: { insertMany } }, listDatabases, insertMany };
}

describe('addSampleData (#38)', () => {
  it('writes each collection once, in order, into the sample database', async () => {
    const { api, listDatabases, insertMany } = fakeApi(['admin', 'shop']);
    const outcome = await addSampleData(api, 'c1', DATA);

    expect(outcome).toEqual({
      ok: true,
      written: [
        { name: 'customers', count: 2 },
        { name: 'products', count: 1 },
        { name: 'orders', count: 3 },
      ],
    });
    expect(listDatabases).toHaveBeenCalledWith({ connectionId: 'c1', includeSystem: true });
    expect(insertMany.mock.calls.map(([input]) => input)).toEqual(
      DATA.map(({ name, docs }) => ({ connectionId: 'c1', dbName: 'latelier_sample', collection: name, docsJson: JSON.stringify(docs) })),
    );
  });

  it.each([
    ['it exists', ['admin', SAMPLE_DB], 'latelier_sample already exists on this server.'],
    ['it exists in another case', ['admin', 'Latelier_Sample'], 'latelier_sample already exists on this server.'],
    [
      'the server lists nothing',
      [],
      'The server did not list its databases, so there is no telling whether latelier_sample exists.',
    ],
    ['the listing fails', { code: 'UNAUTHORIZED', message: 'not allowed' }, 'not allowed'],
    ['the listing fails without a message', {}, 'Could not list the databases.'],
  ])('writes nothing when %s', async (_case, names, message) => {
    const { api, insertMany } = fakeApi(names);
    expect(await addSampleData(api, 'c1', DATA)).toEqual({ ok: false, message, written: [] });
    expect(insertMany).not.toHaveBeenCalled();
  });

  const failOn = (collection: string, error: unknown) => async (input: InsertInput) => {
    if (input.collection === collection) throw error;
    return { insertedCount: (JSON.parse(input.docsJson) as unknown[]).length, insertedIds: [] };
  };

  it('stops at the first failure and counts the part of that batch that landed', async () => {
    const { api, insertMany } = fakeApi(['admin'], failOn('products', { code: 'MONGO', message: 'disk full', details: { insertedCount: 1 } }));
    expect(await addSampleData(api, 'c1', DATA)).toEqual({
      ok: false,
      message: 'disk full',
      written: [
        { name: 'customers', count: 2 },
        { name: 'products', count: 1 },
      ],
    });
    expect(insertMany).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['a batch of which nothing landed', { code: 'MONGO', message: 'no', details: { insertedCount: 0 } }, 'no'],
    ['a count that is no number', { code: 'MONGO', message: 'no', details: { insertedCount: '3' } }, 'no'],
    ['no details', { code: 'MONGO', message: 'no' }, 'no'],
    ['no message', {}, 'Could not write customers.'],
    ['nothing thrown at all', null, 'Could not write customers.'],
  ])('leaves out %s', async (_case, error, message) => {
    const { api } = fakeApi(['admin'], failOn('customers', error));
    expect(await addSampleData(api, 'c1', DATA)).toEqual({ ok: false, message, written: [] });
  });

  it('names the collection a lost connection left in doubt', async () => {
    const { api } = fakeApi(['admin'], failOn('orders', { code: 'NETWORK', message: 'connection lost' }));
    expect(await addSampleData(api, 'c1', DATA)).toEqual({
      ok: false,
      message: 'connection lost',
      written: [
        { name: 'customers', count: 2 },
        { name: 'products', count: 1 },
      ],
      unsure: 'orders',
    });
  });
});

describe('what the dialog says (#38)', () => {
  const a = { name: 'customers', count: 50 };
  const b = { name: 'products', count: 30 };
  const c = { name: 'orders', count: 500 };

  it('lists what was written', () => {
    expect(writtenText([])).toBe('');
    expect(writtenText([a])).toBe('50 customers');
    expect(writtenText([a, b])).toBe('50 customers and 30 products');
    expect(writtenText([a, b, c])).toBe('50 customers, 30 products and 500 orders');
  });

  it('names what a failed attempt left, and only then asks for a drop', () => {
    const failed = (rest: object) => leftBehindText({ ok: false, message: 'x', written: [], ...rest });
    expect(failed({})).toBe('Nothing was written.');
    expect(failed({ written: [a] })).toBe(
      'latelier_sample now holds 50 customers. Drop latelier_sample before trying again.',
    );
    expect(failed({ unsure: 'customers' })).toBe(
      'The connection dropped while writing customers, so some of them may be there too. Drop latelier_sample before trying again.',
    );
    expect(failed({ written: [a], unsure: 'products' })).toBe(
      'latelier_sample now holds 50 customers. The connection dropped while writing products, so some of them may be there too. Drop latelier_sample before trying again.',
    );
  });
});
