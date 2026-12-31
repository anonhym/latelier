import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Binary, BSONRegExp, Long, ObjectId } from 'bson';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { QueryService } from '../../electron/mongo/QueryService';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import type { RecentQueryService } from '../../electron/services/RecentQueryService';
import { andAtRoot, printFilter, type FilterNode } from '../../src/pages/Workspace/filterTree';
import { nodeFromDragged } from '../../src/pages/Workspace/builder';
import { existsNode, literalEquals } from '../../src/pages/Workspace/literalField';
import { summarizeSchema } from '../../src/pages/Workspace/schemaSummary';
import { getSharedMongoUri, makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';

// The unit tests assert the clause's shape; these run it on a real server,
// through the same EJSON path the app sends a filter by (#111).

const OID = new ObjectId('65f000000000000000000001');
const DAY = new Date('2026-01-31T00:00:00.000Z');
const BIG = Long.fromString('9007199254740993');

const DOCS = [
  { _id: 'both', 'a.b': 1, a: { b: 2 } },
  { _id: 'literal', 'a.b': 1 },
  { _id: 'nested', a: { b: 1 } },
  { _id: 'object', 'a.b': { c: 5, 'd.e': 7, l: [10, { q: 1 }] } },
  { _id: 'oid', 'a.b': OID },
  { _id: 'date', 'a.b': DAY },
  { _id: 'long', 'a.b': BIG },
  { _id: 'dollar', 'a.b': '$x' },
  { _id: 'null', 'a.b': null },
  { _id: 'under', x: { 'a.b': 1 } },
  { _id: 'underNull', x: null },
  { _id: 'nullUnder', x: { 'a.b': null } },
  { _id: 'nullInArray', 'a.b': { l: [null] } },
  { _id: 'underScalar', x: 5 },
  { _id: 'inArray', x: [{ z: 1 }, { 'a.b': 1 }] },
  { _id: 'digitKey', 'a.b': { l: { 0: 10 } } },
  { _id: 'dollarName', $x: 1, '$y': { k: 2 } },
  { _id: 'blankName', '': 1 },
  { _id: 'odd', o: { k: 1 }, e: '', n: Number.NaN, r: new BSONRegExp('^a', 'i'), b: new Binary(Buffer.from('abc')) },
];

describe('a filter on a field whose name holds a dot', () => {
  const connectionId = 'lf-conn';
  const dbName = 'lf_db';
  const collection = 'docs';
  let pool: MongoPool;
  let svc: QueryService;

  beforeAll(async () => {
    const conn = makeConnection(connectionId, uriToHostPort(getSharedMongoUri()), { defaultDb: dbName });
    pool = new MongoPool({ repo: makeReader([conn]), vault: { get: () => null } as unknown as SecretsVault });
    svc = new QueryService(pool, { recordFind: async () => {} } as unknown as RecentQueryService);
    const db = await pool.write(connectionId).db(dbName);
    await db.collection(collection).deleteMany({});
    await db.collection<{ _id: string }>(collection).insertMany(DOCS);
  });
  afterAll(() => pool.disconnectAll());

  const run = async (filter: string): Promise<Array<Record<string, unknown>>> => {
    const res = await svc.find({ connectionId, dbName, collection, filter, limit: 100, skip: 0 });
    return JSON.parse(res.documentsJson) as Array<Record<string, unknown>>;
  };
  const ids = async (node: FilterNode): Promise<unknown[]> => {
    const printed = printFilter(andAtRoot({ kind: 'group', logic: '$and', children: [] }, node));
    if (!printed.ok) throw new Error(JSON.stringify(printed.problems));
    return (await run(printed.json)).map((d) => d._id);
  };
  const wireValue = async (id: string, field = 'a.b'): Promise<unknown> => (await run(JSON.stringify({ _id: id })))[0]![field];

  it('matches the literal field and never the nested one', async () => {
    expect(await ids(literalEquals(['a.b'], await wireValue('literal')))).toEqual(['both', 'literal']);
  });

  it.each(['object', 'oid', 'date', 'long', 'dollar', 'null'])('matches the %s value as the results show it', async (id) => {
    expect(await ids(literalEquals(['a.b'], await wireValue(id)))).toEqual([id]);
  });

  it('reaches below, and above, the literal name', async () => {
    expect(await ids(literalEquals(['a.b', 'c'], 5))).toEqual(['object']);
    expect(await ids(literalEquals(['a.b', 'd.e'], 7))).toEqual(['object']);
    expect(await ids(literalEquals(['x', 'a.b'], 1))).toEqual(['under']);
  });

  it('matches a null the field holds, not a null parent', async () => {
    expect(await ids(literalEquals(['x', 'a.b'], null))).toEqual(['nullUnder']);
    expect(await ids(literalEquals(['a.b', 'l', '0'], null))).toEqual(['nullInArray']);
  });

  it('reads a number as an index or a key, whichever the document has, and errors on neither', async () => {
    expect(await ids(literalEquals(['a.b', 'l', '0'], 10))).toEqual(['object', 'digitKey']);
    expect(await ids(literalEquals(['a.b', 'l', '1', 'q'], 1))).toEqual(['object']);
    expect(await ids(literalEquals(['a.b', 'l', '0', 'z.z'], 1))).toEqual([]);
    expect(await ids(literalEquals(['x', '1', 'a.b'], 1))).toEqual(['inArray']);
  });

  it('finds by presence exactly the documents a schema row counts', async () => {
    const docs = await run('{}');
    const entries = summarizeSchema(docs).filter((e) => e.segmentations);
    expect(entries.map((e) => e.path).sort((a, b) => a.localeCompare(b))).toEqual(
      ['a.b', 'a.b.c', 'a.b.d.e', 'a.b.l', 'a.b.l.0', 'a.b.l.q', 'x.a.b'],
    );
    for (const e of entries) {
      expect({ path: e.path, count: (await ids(existsNode(e.path, e.segmentations))).length }).toEqual({
        path: e.path,
        count: Math.round(e.frequency * docs.length),
      });
    }
    expect(await ids(existsNode('x.a.b', [['x', 'a.b']]))).toEqual(['under', 'nullUnder', 'inArray']);
  });

  it('finds the document a value or a name no row can hold came from', async () => {
    const [odd] = await run('{"_id":"odd"}');
    for (const field of ['o', 'e', 'n', 'r', 'b']) {
      expect(await ids(nodeFromDragged({ field, value: odd[field] })), field).toEqual(['odd']);
    }
    expect(await ids(nodeFromDragged({ field: '', value: 1 }))).toEqual(['blankName']);
    expect(await ids(nodeFromDragged({ field: '$x', value: 1 }))).toEqual(['dollarName']);
    expect(await ids(nodeFromDragged({ field: '$y.k', value: 2 }))).toEqual(['dollarName']);
    expect(await ids(existsNode(''))).toEqual(['blankName']);
    expect(await ids(existsNode('$y.k'))).toEqual(['dollarName']);
  });
});
