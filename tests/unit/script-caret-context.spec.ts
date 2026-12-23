import { describe, expect, it } from 'vitest';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { caretContext } from '../../src/components/scriptEditor/caretContext';
import { atCaret } from '../helpers/caret';

/** The context at `|`, with its offsets shown as the text they cover up to the caret. */
function at(marked: string): Record<string, unknown> | null {
  const { source, pos } = atCaret(marked);
  const context = caretContext(javascriptLanguage.parser.parse(source), source, pos);
  if (context === null) return null;
  const { on, from, to, earlier, names, ...rest } = { on: undefined, to: undefined, earlier: undefined, names: undefined, ...context };
  return {
    ...rest,
    ...(on === undefined ? {} : { on: `${on.dbName ?? ''}/${on.collection ?? ''}:${on.type}` }),
    typed: source.slice(from, pos),
    ...(to === undefined ? {} : { text: source.slice(from, to) }),
    ...(earlier === undefined ? {} : { earlier: source.slice(earlier.from, earlier.to) }),
    ...(names === undefined ? {} : { names: names.length > 0 }),
  };
}

const C = '/c:collection';

describe('caretContext: after a dot', () => {
  it.each([
    ['db.|', '/:db', ''],
    ['db.or|', '/:db', 'or'],
    ['db.c.|', C, ''],
    ['db.c?.|', C, ''],
    ['db.c.fi|nd()', C, 'fi'],
    ['db.c.find().|', '/c:cursor', ''],
    ['db.c.find().|\nconst x = 1', '/c:cursor', ''],
    ['db.c\n  .find()\n  .sort({ a: 1 })\n  .li|', '/c:cursor', 'li'],
    ['db.getCollection("c").|', C, ''],
    ['db.getSiblingDB("shop").c.|', 'shop/c:collection', ''],
    ['db.admin().|', '/:admin', ''],
    ['db.c.findOne().|', '/c:value', ''],
    ['db.c.find({ a: db.d.| })', '/d:collection', ''],
  ])('%s', (marked, on, typed) => {
    expect(at(marked)).toEqual({ kind: 'member', on, typed });
  });

  it.each(['foo.|', 'db[x].|', 'd|b', 'db|.c', 'db.c?.|()', 'const c = db.c; c.|'])('nothing at %s', (marked) => {
    expect(at(marked)).toBeNull();
  });
});

describe('caretContext: in an argument', () => {
  const body = (stageOp: string, text: string, typed: string, on = C) => ({ kind: 'body', on, stageOp, text, typed });

  it.each([
    ['db.c.find({ a| })', body('$match', '{ a }', '{ a')],
    ['db.c.find({ a: { b|', body('$match', '{ a: { b', '{ a: { b')],
    ['db.c.find({}, { a| })', body('$project', '{ a }', '{ a')],
    ['db.c.deleteMany({ | })', body('$match', '{  }', '{ ')],
    ['db.c.distinct("a", { | })', body('$match', '{  }', '{ ')],
    ['db.c.find().projection({ | })', body('$project', '{  }', '{ ', '/c:cursor')],
  ])('%s', (marked, expected) => {
    expect(at(marked)).toEqual(expected);
  });

  it.each([
    ['db.c.find({}).sort({ a| })', { on: '/c:cursor', typed: 'a', quoted: false }],
    ['db.c.find({}).sort({ "a|" })', { on: '/c:cursor', typed: 'a', quoted: true }],
    ["db.c.find({}).hint({ '|' })", { on: '/c:cursor', typed: '', quoted: true }],
    ['db.c.createIndex({ a: 1, | })', { on: C, typed: '', quoted: false }],
    ['db.c.find({}, {}, { sort: { | } })', { on: C, typed: '', quoted: false }],
    ...['projection', 'hint', 'min', 'max'].map((option): [string, object] => [
      `db.c.find({}, {}, { ${option}: { | } })`,
      { on: C, typed: '', quoted: false },
    ]),
    ['db.c.insertOne({ | })', { on: C, typed: '', quoted: false, under: [] }],
    ['db.c.insertMany([{ a: 1 }, { b| }])', { on: C, typed: 'b', quoted: false, under: [] }],
    ['db.c.insertOne({ address: { ci| } })', { on: C, typed: 'ci', quoted: false, under: ['address'] }],
    ['db.c.insertOne({ items: [{ | }] })', { on: C, typed: '', quoted: false, under: ['items'] }],
    ['db.c.replaceOne({}, { | })', { on: C, typed: '', quoted: false, under: [] }],
    ['db.c.updateOne({}, { $set: { | } })', { on: C, typed: '', quoted: false }],
    ['db.c.updateOne({}, { $push: { | } })', { on: C, typed: '', quoted: false }],
    ['db.c.updateOne({}, { $set: { address: { | } } })', { on: C, typed: '', quoted: false, under: ['address'] }],
    ['db.c.updateOne({}, { $setOnInsert: { a: { | } } })', { on: C, typed: '', quoted: false, under: ['a'] }],
  ])('a field at %s', (marked, expected) => {
    expect(at(marked)).toEqual({ kind: 'field', ...expected });
  });

  it.each([
    ['db.c.updateOne({}, { | })', { kind: 'update', typed: '', quoted: false }],
    ['db.c.updateMany({}, { $se| })', { kind: 'update', typed: '$se', quoted: false }],
    ['db.c.updateOne({}, { $push: { tags: { | } } })', { kind: 'modifier', typed: '', quoted: false }],
    ['db.c.updateOne({}, { $addToSet: { tags: { "$|" } } })', { kind: 'modifier', typed: '$', quoted: true }],
    ['db.c.updateOne({}, {}, { up| })', { kind: 'option', typed: 'up', quoted: false, names: true }],
    ['db.c.aggregate([], { | })', { kind: 'option', typed: '', quoted: false, names: true }],
    ['db.c.aggregate([{ | }])', { kind: 'stage', typed: '', quoted: false }],
    ['db.c.aggregate([{ $ma| }])', { kind: 'stage', typed: '$ma', quoted: false }],
    ['db.c.aggregate([{ "$ma|" }])', { kind: 'stage', typed: '$ma', quoted: true }],
    ['db.c.updateOne({}, [{ | }])', { kind: 'stage', typed: '', quoted: false }],
  ])('%s', (marked, expected) => {
    expect(at(marked)).toEqual(expected);
  });

  it('a pipeline stage carries its body and the stages before it', () => {
    expect(at('db.c.aggregate([{ $match: { a: 1 } }, { $group: { _id: "$|" } }, { $sort: { b: 1 } }])')).toEqual({
      ...body('$group', '{ _id: "$" }', '{ _id: "$'),
      earlier: '{ $match: { a: 1 } }, ',
    });
    expect(at('db.c.aggregate([{ $unwind: "$|" }])')).toMatchObject({ stageOp: '$unwind', text: '"$"', earlier: '' });
    expect(at('db.c.aggregate([{ $unwind: | }])')).toMatchObject({ stageOp: '$unwind', typed: '' });
  });

  it('a value starts at the caret when only space comes before it', () => {
    expect(at('db.c.aggregate([{ $unwind: | "$a" }])')).toMatchObject({ typed: '', text: ' "$a"' });
  });

  it('finds the right key among others', () => {
    expect(at('db.c.updateOne({}, { x, [k]: 1, $set: { a: 1 }, $pull: { results: { | } }, $inc: { n: 1 } })')).toEqual(
      body('$match', '{ results: {  } }', '{ results: { '),
    );
  });

  it('what $pull removes reads as a filter', () => {
    expect(at('db.c.updateOne({}, { $pull: { results: { | } } })')).toEqual(
      body('$match', '{ results: {  } }', '{ results: { '),
    );
  });

  it.each([
    'db.c.find(|)',
    'db.c.find(q, |)',
    'db.c.insertOne({ a: | })',
    'db.c.insertOne({ a: { $date: { | } } })',
    'db.c.find().sort({ a: { | } })',
    'db.c.updateOne({}, { a: { | } })',
    'db.c.updateOne({}, { $inc: { a: { | } } })',
    'db.c.updateOne({}, { $push: { tags: { $each: [{ | }] } } })',
    'db.c.updateOne({}, "|")',
    'db.c.drop({ | })',
    'db.c.updateOne({}, {}, { hint: { a: { | } } })',
    'db.c.updateOne({}, {}, { writeConcern: { | } })',
    'db.c.aggregate(|)',
    'db.c.aggregate({ | })',
    'db.c.aggregate([|])',
    'db.c.aggregate(x ?? { | })',
    'db.c.aggregate([[{ | }]])',
    'db.c.aggregate([{}|])',
    'db.c.aggregate([{ a: | }])',
    'db.c.find().sort({ a: | })',
    'db.c.find({}, {}, { limit: | })',
    'db.c.find({}, {}, {}, { | })',
    'db.c.aggregate([stage(|)])',
    'db.c.aggregate(["|"])',
    'db.c.aggregate([{ a: { | } }])',
    'db.c.bulkWrite([{ | }])',
    'db.c.find().limit(|)',
  ])('nothing at %s', (marked) => {
    expect(at(marked)).toBeNull();
  });
});
