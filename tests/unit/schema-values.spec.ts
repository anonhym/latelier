import { describe, it, expect } from 'vitest';
import {
  sampleValues,
  summarizeValues,
  valueFilterNode,
  valueText,
  type FieldValues,
  type SampledValue,
} from '../../src/pages/Workspace/schemaValues';

const int = (n: number) => ({ $numberInt: String(n) });
const docsOf = (...values: unknown[]) => values.map((a) => ({ a }));
const field = (docs: unknown[], path = 'a'): FieldValues => sampleValues(docs).get(path)!;
const texts = (list: SampledValue[]) => list.map((v) => valueText(v, 'UTC'));
const only = (value: unknown): SampledValue => [...field([{ a: value }]).values.values()][0]!;
const json = (v: SampledValue, path = 'a') => {
  const node = valueFilterNode(path, v);
  return node?.kind === 'raw' ? JSON.parse(node.json) : node;
};

describe('sampleValues', () => {
  it('counts each distinct value, and keeps 1, "1" and a long 1 apart', () => {
    const f = field(docsOf(int(1), '1', int(1), { $numberLong: '1' }, null));
    expect(f.total).toBe(5);
    expect(f.list).toBe(false);
    expect([...f.values.values()].map((v) => [v.value, v.count])).toEqual([
      [int(1), 2],
      ['1', 1],
      [{ $numberLong: '1' }, 1],
      [null, 1],
    ]);
  });

  it('ignores documents that are not objects', () => {
    expect([...sampleValues([null, 5, 'x']).keys()]).toEqual([]);
  });

  it('walks sub-documents and lists of documents, giving objects no value', () => {
    const out = sampleValues([{ o: { b: 'x' }, items: [{ q: 'y' }, { q: 'z' }, { $oid: 'f'.repeat(24) }] }]);
    expect(out.has('o')).toBe(false);
    expect([...out.get('o.b')!.values.values()].map((v) => v.value)).toEqual(['x']);
    expect(out.get('items.q')!.total).toBe(2);
    // The one scalar element of `items` is a value of `items`.
    expect(out.get('items')!.total).toBe(1);
  });

  it('lists the elements of a list, and a list inside a list without keeping it', () => {
    const f = field([{ a: ['x', ['secret'], ['other']] }, { a: ['x'] }]);
    expect(f.list).toBe(true);
    expect([...f.values.values()]).toEqual([
      { value: 'x', count: 2, spellings: [['a']], lists: [[1]], docs: [0, 1] },
      { count: 2, spellings: [['a']], lists: [[1]], docs: [0] },
    ]);
    expect(texts([...f.values.values()])).toEqual(['"x"', '[…]']);
  });

  it.each([
    ['Code with a scope', { $code: 'f()', $scope: { password: 'p@ss' } }],
    ['a sub-document spelled like a sentinel', { $symbol: [{ token: 'p@ss' }] }],
  ])('does not keep %s that holds a secret name', (_, hidden) => {
    const out = sampleValues([{ a: hidden }, { a: { $code: 'g()', $scope: { n: 'ok' } } }]);
    expect([...out.get('a')!.values.values()]).toHaveLength(1);
    expect(JSON.stringify([...out.get('a')!.values])).not.toContain('p@ss');
  });

  it.each([
    ['at the top', { password: 'hunter2' }],
    ['as a list', { token: ['hunter2'] }],
    ['with any casing', { ApiKey: 'hunter2' }],
    ['above an object', { secret: { inner: { v: 'hunter2' } } }],
    ['below an object', { o: { p: { pwd: 'hunter2' } } }],
    ['inside a list of objects', { items: [{ passphrase: 'hunter2' }] }],
    ['in an object behind a scalar element', { items: [1, { password: 'hunter2' }] }],
    ['spelled with a literal dot', { 'user.password': 'hunter2' }],
  ])('never reads a secret-named path %s', (_, doc) => {
    const out = sampleValues([doc]);
    expect(JSON.stringify([...out].map(([k, v]) => [k, [...v.values]]))).not.toContain('hunter2');
  });

  it('records every spelling of a path that merges a literal dot with nesting', () => {
    const f = field([{ 'a.b': 'x' }, { a: { b: 'x' } }], 'a.b');
    expect([...f.values.values()][0]!.spellings).toEqual([['a.b'], ['a', 'b']]);
  });
});

describe('sampleValues — paths and spellings', () => {
  it('keeps two spellings whose names differ only in where the dot falls', () => {
    const f = field([{ 'a.': { b: 'x' } }, { a: { '.b': 'x' } }], 'a..b');
    expect([...f.values.values()][0]!.spellings).toEqual([['a.', 'b'], ['a', '.b']]);
  });

  it('has no rows below a list whose first element is not a document, as the schema table has none', () => {
    expect([...sampleValues([{ items: [1, { q: 'x' }] }]).keys()]).toEqual(['items']);
  });
});

describe('summarizeValues', () => {
  it('lists five distinct values or fewer all as Most common, with no samples', () => {
    const s = summarizeValues(field(docsOf('a', 'b', 'b', 'c', 'd', 'e')));
    expect(texts(s.common)).toEqual(['"b"', '"a"', '"c"', '"d"', '"e"']);
    expect(s.more).toBe(0);
    expect(s.samples).toEqual([]);
    expect(s.allDifferent).toBe(false);
  });

  it('lists the top five of six, ties in sample order, and samples the rest', () => {
    const s = summarizeValues(field(docsOf('a', 'b', 'c', 'd', 'e', 'f', 'f')));
    expect(texts(s.common)).toEqual(['"f"', '"a"', '"b"', '"c"', '"d"']);
    expect(s.more).toBe(1);
    expect(texts(s.samples)).toEqual(['"e"']);
  });

  it('stops at five samples', () => {
    const s = summarizeValues(field(docsOf(...'aabbccddeefghijklm')));
    expect(texts(s.samples)).toEqual(['"f"', '"g"', '"h"', '"i"', '"j"']);
    expect(s.more).toBe(8);
  });

  it('takes samples from different documents', () => {
    const s = summarizeValues(
      field([{ a: ['1', '2', '3', '4', '5'] }, { a: ['1', '2', '3', '4', '5'] }, { a: ['x', 'y'] }, { a: ['z'] }]),
    );
    expect(texts(s.samples)).toEqual(['"x"', '"z"']);
  });

  it('says every value is different and shows only samples', () => {
    const s = summarizeValues(field(docsOf('a', 'b')));
    expect(s.allDifferent).toBe(true);
    expect(s.common).toEqual([]);
    expect(s.more).toBe(0);
    expect(texts(s.samples)).toEqual(['"a"', '"b"']);
  });

  it('lists a single value as Most common', () => {
    const s = summarizeValues(field(docsOf('a')));
    expect(s.allDifferent).toBe(false);
    expect(texts(s.common)).toEqual(['"a"']);
  });
});

describe('valueText', () => {
  it.each([
    [int(1), '1'],
    ['1', '"1"'],
    [null, 'null'],
    [true, 'true'],
    [{ $numberLong: '1' }, 'NumberLong("1")'],
    [{ $numberDouble: '1.0' }, 'Double(1)'],
    [{ $oid: '0123456789abcdef01234567' }, 'ObjectId("0123456789abcdef01234567")'],
    [{ $binary: { base64: 'AAECAwQFBgcICQoLDA0ODw==', subType: '04' } }, 'UUID("00010203-0405-0607-0809-0a0b0c0d0e0f")'],
    [{ $binary: { base64: 'AAECAw==', subType: '04' } }, 'Binary, subtype 04, 4 bytes'],
    [{ $binary: { base64: 'AA==', subType: '00' } }, 'Binary, subtype 00, 1 byte'],
    [{ $binary: { base64: 'AAECAwQFBgcICQoLDA0ODw==', subType: '00' } }, 'Binary, subtype 00, 16 bytes'],
  ])('writes %j as %s', (value, text) => {
    expect(valueText(only(value), 'UTC')).toBe(text);
  });

  it('writes a date in the given zone', () => {
    const date = { $date: { $numberLong: '0' } };
    expect(valueText(only(date), 'UTC')).toContain('1970-01-01T00:00:00');
    expect(valueText(only(date), 'Asia/Tokyo')).toContain('1970-01-01T09:00:00');
  });

  it('writes a value that prints over several lines on one', () => {
    expect(valueText(only({ $code: 'f', $scope: { a: 'x', b: 'y' } }), 'UTC')).toBe(
      '{ $code: "f", $scope: { a: "x", b: "y" } }',
    );
  });

  it('counts no bytes for a Binary without any', () => {
    expect(valueText(only({ $binary: { subType: '00' } }), 'UTC')).toBe('Binary, subtype 00, 0 bytes');
  });

  it('cuts a long text at 80 characters and gives its length', () => {
    expect(valueText(only('x'.repeat(80)), 'UTC')).toBe(`"${'x'.repeat(80)}"`);
    expect(valueText(only('x'.repeat(1234)), 'UTC')).toBe(`"${'x'.repeat(80)}"… (1,234 characters)`);
  });

  it('never cuts through a surrogate pair', () => {
    expect(valueText(only('😀'.repeat(81)), 'UTC')).toBe(`"${'😀'.repeat(80)}"… (81 characters)`);
  });

  it('cuts any other long printed value', () => {
    const text = valueText(only({ $code: 'y'.repeat(500) }), 'UTC');
    expect(text).toHaveLength(121);
    expect(text.endsWith('…')).toBe(true);
    expect(text).not.toContain('\n');
  });
});

describe('valueFilterNode', () => {
  it('matches the whole value', () => {
    const long = 'x'.repeat(500);
    expect(json(only(long))).toEqual({ a: long });
    expect(json(only({ $oid: 'f'.repeat(24) }))).toEqual({ a: { $oid: 'f'.repeat(24) } });
  });

  it.each([
    [int(1), 'int'],
    [{ $numberLong: '1' }, 'long'],
    [{ $numberDouble: '1.0' }, 'double'],
    [{ $numberDecimal: '1' }, 'decimal'],
  ])('names the type of the number %j', (value, type) => {
    expect(json(only(value))).toEqual({ a: { $eq: value, $type: type, $not: { $type: 'array' } } });
  });

  it('asks for a stored null, not a missing field', () => {
    expect(json(only(null))).toEqual({ a: { $type: 'null' } });
  });

  it('compares a regular expression rather than matching with it', () => {
    const regex = { $regularExpression: { pattern: 'a', options: '' } };
    expect(json(only(regex))).toEqual({ a: { $eq: regex } });
  });

  it('offers no filter for undefined or for a list inside a list', () => {
    expect(valueFilterNode('a', only({ $undefined: true }))).toBeUndefined();
    expect(valueFilterNode('a', only([['x']]))).toBeUndefined();
  });

  it('names a field with a literal dot through $getField, beside the nested spelling', () => {
    const v = [...field([{ 'a.b': 'x' }, { a: { b: 'x' } }, { a: { b: 'x' } }], 'a.b').values.values()][0]!;
    const node = valueFilterNode('a.b', v);
    expect(node?.kind).toBe('group');
    if (node?.kind !== 'group') return;
    expect(node.logic).toBe('$or');
    expect(node.children.map((c) => (c.kind === 'raw' ? c.json : ''))).toEqual([
      expect.stringContaining('$getField'),
      '{"a.b":"x"}',
    ]);
  });

  it('writes the plain clause once for two plain spellings', () => {
    const v = { value: 'x', count: 2, lists: [[]], docs: [0], spellings: [['a'], ['a']] };
    expect(json(v)).toEqual({ a: 'x' });
  });

  it('names a $-field through $expr', () => {
    const v = [...field([{ $a: 'x' }], '$a').values.values()][0]!;
    expect(valueFilterNode('$a', v)).toMatchObject({ kind: 'raw', json: expect.stringContaining('$getField') });
  });

  it('offers no filter for a list element under a literal dotted name', () => {
    const v = [...field([{ 'a.b': ['x'] }], 'a.b').values.values()][0]!;
    expect(valueFilterNode('a.b', v)).toBeUndefined();
  });
});

describe('valueFilterNode — lists and refusals', () => {
  const first = (docs: unknown[], path: string) => [...field(docs, path).values.values()][0]!;

  it('asks one element for both the number and its type', () => {
    const v = first([{ a: [int(1)] }], 'a');
    expect(json(v)).toEqual({ a: { $elemMatch: { $eq: int(1), $type: 'int' } } });
  });

  it('asks for either shape when the field held the number alone and in a list', () => {
    const v = first([{ a: int(1) }, { a: [int(1)] }], 'a');
    const node = valueFilterNode('a', v);
    expect(node).toEqual({
      kind: 'group',
      logic: '$or',
      children: [
        { kind: 'raw', json: JSON.stringify({ a: { $eq: int(1), $type: 'int', $not: { $type: 'array' } } }) },
        { kind: 'raw', json: JSON.stringify({ a: { $elemMatch: { $eq: int(1), $type: 'int' } } }) },
      ],
    });
  });

  // `$eq` and `$type` on `items.n` could each be met by a different element (#533).
  it.each([
    ['in a list of documents', [{ a: [{ n: int(1) }] }], 'a.n', { a: { $elemMatch: { n: { $eq: int(1), $type: 'int', $not: { $type: 'array' } } } } }],
    ['in a list in a list of documents', [{ a: [{ n: [int(1)] }] }], 'a.n', { a: { $elemMatch: { n: { $elemMatch: { $eq: int(1), $type: 'int' } } } } }],
    ['below an object in a list', [{ o: { a: [{ p: { n: int(1) } }] } }], 'o.a.p.n', { 'o.a': { $elemMatch: { 'p.n': { $eq: int(1), $type: 'int', $not: { $type: 'array' } } } } }],
  ])('asks one element for a number %s', (_, docs, path, want) => {
    expect(json(first(docs, path), path)).toEqual(want);
  });

  it.each([
    ['{"__proto__":{"$numberInt":"1"}}', '__proto__', '{"__proto__":{"$eq":{"$numberInt":"1"},"$type":"int","$not":{"$type":"array"}}}'],
    ['{"a":[{"__proto__":[{"$numberInt":"1"}]}]}', 'a.__proto__', '{"a":{"$elemMatch":{"__proto__":{"$elemMatch":{"$eq":{"$numberInt":"1"},"$type":"int"}}}}}'],
  ])('keeps the clause of a number named __proto__ in %s', (doc, path, want) => {
    expect(valueFilterNode(path, first([JSON.parse(doc)], path))).toEqual({ kind: 'raw', json: want });
  });

  it('rules a list out where the number was also seen without one', () => {
    const typed = { $eq: int(1), $type: 'int', $not: { $type: 'array' } };
    const node = valueFilterNode('o.a.n', first([{ o: { a: { n: int(1) } } }, { o: { a: [{ n: int(1) }, { n: int(1) }] } }], 'o.a.n'));
    expect(node?.kind === 'group' && node.children.map((c) => c.kind === 'raw' && JSON.parse(c.json))).toEqual([
      { 'o.a': { $not: { $type: 'array' } }, 'o.a.n': typed },
      { 'o.a': { $elemMatch: { n: typed } } },
    ]);
  });

  it('names the type of a number under a literal dotted name', () => {
    const v = first([{ 'a.b': int(1) }], 'a.b');
    const node = valueFilterNode('a.b', v);
    expect(node?.kind === 'raw' && node.json).toContain('"$type"');
  });

  it.each([
    ['a dotted name inside a list', [{ items: [{ 'a.b': 'x' }] }], 'items.a.b'],
    ['a list under a dotted name', [{ 'a.b': [{ q: 'x' }] }], 'a.b.q'],
    ['a list under a $ name', [{ $x: [{ q: 'x' }] }], '$x.q'],
    ['an object below a list', [{ items: [{ o: { 'a.b': 'x' } }] }], 'items.o.a.b'],
    ['a dotted name alone and a list beside it', [{ 'a.b': 'x' }, { a: [{ b: 'x' }] }], 'a.b'],
  ])('offers no filter for %s', (_, docs, path) => {
    expect(valueFilterNode(path, first(docs, path))).toBeUndefined();
  });

  it('offers no filter for a date main refuses to read', () => {
    expect(valueFilterNode('a', only({ $date: { $numberLong: '9999999999999999' } }))).toBeUndefined();
  });

  it('writes a Binary that is not base64 by its type, without decoding it', () => {
    const value = { $binary: { base64: '!'.repeat(22), subType: '04' } };
    expect(valueText(only(value), 'UTC')).toBe('Binary, subtype 04, 16 bytes');
  });
});
