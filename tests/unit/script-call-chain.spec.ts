import { describe, expect, it } from 'vitest';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { argumentAt, resolveChain } from '../../src/components/scriptEditor/callChain';
import { atCaret } from '../helpers/caret';

const reader = (source: string) => (from: number, to: number) => source.slice(from, to);

function resolve(source: string) {
  const statement = javascriptLanguage.parser.parse(source).topNode.firstChild!;
  return resolveChain(statement.firstChild!, reader(source));
}

/** `|` marks the caret. */
function argument(marked: string) {
  const { source, pos } = atCaret(marked);
  const tree = javascriptLanguage.parser.parse(source);
  const at = argumentAt(tree.resolveInner(pos, -1), pos, reader(source));
  return at && {
    name: at.signature.name,
    index: at.index,
    value: at.value && source.slice(at.value.from, at.value.to),
    collection: at.call?.on.collection,
  };
}

describe('resolveChain', () => {
  it.each([
    ['db', { type: 'db' }],
    ['db.orders', { type: 'collection', collection: 'orders' }],
    ['db?.orders', { type: 'collection', collection: 'orders' }],
    ['db.getCollection("my-orders")', { type: 'collection', collection: 'my-orders' }],
    ['db.getCollection(name)', { type: 'collection' }],
    ['db.getCollection("a\\x62")', { type: 'collection' }],
    ['db.getCollection()', { type: 'collection' }],
    ['db.getSiblingDB("shop")', { type: 'db', dbName: 'shop' }],
    ['db.getSiblingDB(name)', { type: 'db', dbName: null }],
    ['db.getSiblingDB("shop").orders.find()', { type: 'cursor', dbName: 'shop', collection: 'orders' }],
    ['db.getSiblingDB("shop").getCollection("x")', { type: 'collection', dbName: 'shop', collection: 'x' }],
    ['db.orders.find().sort({ a: 1 })\n  .limit(5)', { type: 'cursor', collection: 'orders' }],
    ['db.orders.findOne()', { type: 'value', collection: 'orders' }],
    ['db.admin()', { type: 'admin' }],
    ['db.listCollections()', { type: 'cursor' }],
  ])('%s', (source, expected) => {
    expect(resolve(source)).toEqual({ dbName: undefined, collection: undefined, ...expected });
  });

  it.each([
    'other.orders', 'db[name]', 'db.orders.nope()', 'db.orders.find', 'db.orders.x', 'db.stats', 'orders()', '1',
    'db.orders.find + 1', 'db.orders.find`x`', '(db.orders)', 'orders()()',
    'db.orders.findOne().name', 'db.orders.findOne().toString()', 'new db.orders()',
  ])('%s is not known', (source) => {
    expect(resolve(source)).toBeNull();
  });

  it('gives up on an absurdly long chain rather than overflowing', () => {
    expect(resolve(`db.c.find()${'.limit(1)'.repeat(30)}`)?.type).toBe('cursor');
    expect(resolve(`db.c.find()${'.limit(1)'.repeat(5000)}`)).toBeNull();
  });
});

describe('argumentAt', () => {
  it.each([
    ['db.c.updateOne(|)', 0, null],
    ['db.c.updateOne(|', 0, null],
    ['db.c.updateOne({ a: 1 }|, x)', 0, '{ a: 1 }'],
    ['db.c.updateOne({ a: 1 },| x)', 1, 'x'],
    ['db.c.updateOne({ a: [1, 2] }, |)', 1, null],
    ['db.c.updateOne("a, b|")', 0, '"a, b"'],
    ['db.c.updateOne(`a, ${"b, c"}|`)', 0, '`a, ${"b, c"}`'],
    ['db.c.updateOne(/* a, b */ {|})', 0, '{}'],
    ['db.c.updateOne({} /* , */, |)', 1, null],
    ['db.c.updateOne({ a: 1 } /* b */|)', 0, '{ a: 1 }'],
    ['db.c.updateOne({ a: 1 } // b\n|)', 0, '{ a: 1 }'],
    ['db.c.updateOne({},\n// a, b\n{}, |)', 2, null],
  ])('%s', (marked, index, value) => {
    expect(argument(marked)).toEqual({ name: 'updateOne', index, value, collection: 'c' });
  });

  it('reads the innermost call', () => {
    expect(argument('db.c.find({ _id: ObjectId(|) })')).toMatchObject({ name: 'ObjectId', index: 0 });
    expect(argument('db.c.find({ _id: new ObjectId(|) })')).toMatchObject({ name: 'ObjectId' });
    expect(argument('db.c.insertOne(db.d.findOne({|}))')).toMatchObject({ name: 'findOne', collection: 'd' });
    expect(argument('db.c.insertOne(db.d.findOne({})|)')).toMatchObject({ name: 'insertOne', collection: 'c' });
  });

  it.each([
    'db.c.find()|', 'db.c.find|()', 'db.c.find({ a: mine(|) })', 'db.c.find().forEach((d) => { | })', 'db.c.nope(|)',
    'db(|)', 'db.c.find({ a: new Mine(|) })', '|', 'db.c.find().forEach(function () { return 1; | })',
  ])('nothing at %s', (marked) => {
    expect(argument(marked)).toBeNull();
  });
});
