import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Binary, Decimal128, Double, Int32, Long, MongoClient, ObjectId, type Document } from 'mongodb';
import { ejsonEncodeArray, safeEjsonParse } from '../../electron/mongo/ejson';
import { sampleValues, valueFilterNode } from '../../src/pages/Workspace/schemaValues';
import { andAtRoot, parseFilter, printFilter } from '../../src/pages/Workspace/filterTree';
import { getSharedMongoUri } from '../helpers/mongo';

// Filter by this value, run the way the Documents view runs it: the node is
// put into the filter text, and main parses that text for the server.
describe('schema value filters against a server', () => {
  let client: MongoClient;

  beforeAll(async () => {
    client = await MongoClient.connect(getSharedMongoUri(), { promoteValues: false });
  });
  afterAll(async () => {
    await client.close();
  });

  const values: [string, unknown][] = [
    ['string', '1'],
    ['long string', 'x'.repeat(300)],
    ['int', new Int32(1)],
    ['long', Long.fromNumber(1)],
    ['double', new Double(1)],
    ['decimal', Decimal128.fromString('1')],
    ['null', null],
    ['boolean', true],
    ['date', new Date(0)],
    ['objectid', new ObjectId('0123456789abcdef01234567')],
    ['binary', new Binary(Buffer.from([1, 2, 3]))],
    ['regex', /a/],
    ['list', ['el', 'other']],
  ];

  it('matches the documents that hold that exact value, type included', async () => {
    const coll = client.db('schema_value_filter').collection<Document>('c');
    await coll.deleteMany({});
    await coll.insertMany([...values.map(([name, v]) => ({ name, v })), { name: 'missing' }, { name: 'text a', v: 'a' }]);
    const stored = await coll.find({}).toArray();

    for (const doc of stored.filter((d) => d.name !== 'missing')) {
      const sample = ejsonEncodeArray([doc]);
      const field = sampleValues(sample).get('v')!;
      const first = [...field.values.values()][0]!;
      const parsed = parseFilter('{}');
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const printed = printFilter(andAtRoot(parsed.root, valueFilterNode('v', first)!));
      expect(printed.ok).toBe(true);
      if (!printed.ok) continue;
      const found = await coll.find(safeEjsonParse(printed.json)).toArray();
      expect(found.map((d) => d.name), `${doc.name}: ${printed.json}`).toEqual([doc.name]);
    }
  });

  it('finds a field whose own name holds a dot', async () => {
    const coll = client.db('schema_value_filter').collection<Document>('dotted');
    await coll.deleteMany({});
    await coll.insertMany([{ 'a.b': 'x' }, { a: { b: 'y' } }]);
    const sample = ejsonEncodeArray(await coll.find({}).toArray());
    const first = [...sampleValues(sample).get('a.b')!.values.values()][0]!;
    const node = valueFilterNode('a.b', first)!;
    expect(node.kind).toBe('raw');
    if (node.kind !== 'raw') return;
    const found = await coll.find(safeEjsonParse(node.json)).toArray();
    expect(found).toHaveLength(1);
    expect(found[0]!['a.b']).toBe('x');
  });

  it('tells number types apart in a list and under a literal dotted name', async () => {
    const coll = client.db('schema_value_filter').collection<Document>('numbers');
    await coll.deleteMany({});
    await coll.insertMany([
      { name: 'list int', v: [new Int32(1), new Int32(2)] },
      { name: 'list long', v: [Long.fromNumber(1), new Int32(2)] },
      { name: 'dot int', 'a.b': new Int32(1) },
      { name: 'dot long', 'a.b': Long.fromNumber(1) },
    ]);
    const stored = await coll.find({}).toArray();
    const namesFor = async (name: string, path: string) => {
      const sample = ejsonEncodeArray(stored.filter((d) => d.name === name));
      const first = [...sampleValues(sample).get(path)!.values.values()][0]!;
      const node = valueFilterNode(path, first)!;
      expect(node.kind).toBe('raw');
      const found = await coll.find(safeEjsonParse(node.kind === 'raw' ? node.json : '{}')).toArray();
      return found.map((d) => d.name);
    };
    expect(await namesFor('list int', 'v')).toEqual(['list int']);
    expect(await namesFor('dot int', 'a.b')).toEqual(['dot int']);
  });

  it('matches a number held alone or in a list, and no list that only has its value as another type', async () => {
    const coll = client.db('schema_value_filter').collection<Document>('mixed');
    await coll.deleteMany({});
    await coll.insertMany([
      { name: 'alone', v: new Int32(1) },
      { name: 'listed', v: [new Int32(1)] },
      { name: 'other types', v: [Long.fromNumber(1), new Int32(2)] },
    ]);
    const sample = ejsonEncodeArray(await coll.find({ name: { $ne: 'other types' } }).toArray());
    const first = [...sampleValues(sample).get('v')!.values.values()][0]!;
    const parsed = parseFilter('{}');
    if (!parsed.ok) throw new Error(parsed.reason);
    const printed = printFilter(andAtRoot(parsed.root, valueFilterNode('v', first)!));
    if (!printed.ok) throw new Error('not printable');
    const found = await coll.find(safeEjsonParse(printed.json)).toArray();
    expect(found.map((d) => d.name).sort((a, b) => a.localeCompare(b))).toEqual(['alone', 'listed']);
  });

  it('matches a number in a list of documents by one element, not by two that mix types (#533)', async () => {
    const coll = client.db('schema_value_filter').collection<Document>('items');
    await coll.deleteMany({});
    const [one, two, long] = [new Int32(1), new Int32(2), Long.fromNumber(1)];
    await coll.insertMany([
      { name: 'object', o: { items: { n: one } } },
      { name: 'list', o: { items: [{ n: two }, { n: one }] } },
      { name: 'inner list', o: { items: [{ n: [two, one] }] } },
      { name: 'mixed list', o: { items: [{ n: long }, { n: two }] } },
      { name: 'mixed inner list', o: { items: [{ n: [long, two] }] } },
    ]);
    const stored = await coll.find({}).toArray();
    const held = ['inner list', 'list', 'object'];
    for (const names of [['list'], ['inner list'], held]) {
      const sample = ejsonEncodeArray(stored.filter((d) => names.includes(String(d.name))));
      const value = [...sampleValues(sample).get('o.items.n')!.values.values()].find((v) => JSON.stringify(v.value).includes('"1"'))!;
      const parsed = parseFilter('{}');
      if (!parsed.ok) throw new Error(parsed.reason);
      const printed = printFilter(andAtRoot(parsed.root, valueFilterNode('o.items.n', value)!));
      if (!printed.ok) throw new Error('not printable');
      const found = (await coll.find(safeEjsonParse(printed.json)).toArray()).map((d) => String(d.name));
      for (const name of names) expect(found, printed.json).toContain(name);
      expect(found.filter((n) => n.startsWith('mixed')), printed.json).toEqual([]);
    }
  });
});

