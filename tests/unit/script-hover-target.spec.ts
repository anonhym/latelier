import { describe, expect, it } from 'vitest';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { hoverTarget } from '../../src/components/scriptEditor/hoverTarget';
import { atCaret } from '../helpers/caret';

/** What hovering the character after `|` shows, and the text it is about. */
function hover(marked: string) {
  const { source, pos } = atCaret(marked);
  const target = hoverTarget(javascriptLanguage.parser.parse(source), source, pos, 1);
  if (target === null) return null;
  const over = source.slice(target.from, target.to);
  return target.kind === 'name'
    ? { over, title: target.title, summary: target.summary }
    : { over, kind: target.kind, op: target.op.name, class: target.op.class, text: target.op.description };
}

describe('hoverTarget', () => {
  it.each([
    ['db.c.up|dateOne({}, {})', 'updateOne', 'updateOne(filter, update, options?)'],
    ['db.c.find().|sort({})', 'sort', 'sort(keys)'],
    ['db.c.|find().sort({})', 'find', 'find(filter?, projection?, options?)'],
    ['db.|getCollection("c").find()', 'getCollection', 'getCollection(name)'],
    ['|ObjectId()', 'ObjectId', 'ObjectId(hex?)'],
    ['new |ObjectId()', 'ObjectId', 'ObjectId(hex?)'],
    ['|db.c.find()', 'db', 'db'],
    ['|Binary("")', 'Binary', expect.stringMatching(/^Binary\(\w+\??, \w+\??\)$/)],
  ])('%s', (marked, over, title) => {
    expect(hover(marked)).toEqual({ over, title, summary: expect.stringMatching(/\.$/) });
  });

  it.each([
    ['db.c.updateOne({}, { |$set: { a: 1 } })', '$set', 'update'],
    ['db.c.aggregate([{ |$set: { a: 1 } }])', '$set', 'stage'],
    ['db.c.find({ a: { |$eq: 1 } })', '$eq', 'query'],
    ['db.c.find({ a: { "|$eq": 1 } })', '$eq', 'query'],
    ['db.c.aggregate([{ $project: { a: { "|$eq": [1, 2] } } }])', '$eq', 'expression'],
    ['db.c.updateOne({}, { |$push: { a: 1 } })', '$push', 'update'],
    ['db.c.updateOne({}, { "|$max": { a: 1 } })', '$max', 'update'],
    ['db.c.aggregate([{ $project: { a: { |$eq: [1, 2] } } }])', '$eq', 'expression'],
    ['db.c.aggregate([{ $group: { _id: 1, n: { |$sum: 1 } } }])', '$sum', 'accumulator'],
    ['const q = { |$match: {} }', '$match', 'stage'],
  ])('%s', (marked, op, cls) => {
    const shown = hover(marked);
    expect(shown).toMatchObject({ kind: 'operator', op, class: cls, text: expect.stringMatching(/\w/) });
    expect(shown!.over.replaceAll('"', '')).toBe(op);
  });

  it.each([
    'db.|c.find()', 'db.c.|nope()', 'foo.|find()', 'mine|()', 'db.c.find({ |age: 1 })', 'db.c.find({ a: "|$eq" })',
    'db.c.find({ a: { $eq: |1 } })', 'const q = { $match: "|x" }', 'const q = { [|"$eq"]: 1 }', 'f(|)', 'const { |a } = b',
    'const q = { |$nothing: 1 }', 'const q = { [|$eq]: 1 }', '|1', 'db.c.|find', 'db.c.findOne().|name', '',
  ])('nothing at %s', (marked) => {
    expect(hover(marked.includes('|') ? marked : `|${marked}`)).toBeNull();
  });
});
