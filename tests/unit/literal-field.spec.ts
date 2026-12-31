import { describe, it, expect } from 'vitest';
import { existsNode, literalEquals, literalSegments, onlyLiteral, pathRefusal } from '../../src/pages/Workspace/literalField';
import { condFromDragged, dropOnRow, nodeFromDragged } from '../../src/pages/Workspace/builder';
import { andAtRoot, parseFilter, printFilter, type CondNode, type FilterNode } from '../../src/pages/Workspace/filterTree';

const jsonOf = (node: FilterNode): unknown => {
  if (node.kind !== 'raw') throw new Error(`expected a raw node, got ${node.kind}`);
  return JSON.parse(node.json);
};
const operandOf = (value: unknown): unknown =>
  (jsonOf(literalEquals(['a.b'], value)) as { $expr: { $eq: unknown[] } }).$expr.$eq[1];

const keyAt = (field: string, at = '$$at'): unknown => ({
  $cond: [{ $eq: [{ $type: at }, 'object'] }, { $getField: { field, input: at } }, '$$REMOVE'],
});

describe('literalSegments', () => {
  it('returns the names only when one holds a dot of its own', () => {
    expect(literalSegments(['a.b'])).toEqual(['a.b']);
    expect(literalSegments(['x', 'a.b', 'c'])).toEqual(['x', 'a.b', 'c']);
    expect(literalSegments(['a', 'b'])).toBeUndefined();
    expect(literalSegments([])).toBeUndefined();
  });
});

describe('literalEquals', () => {
  it('names a top-level field through $getField', () => {
    expect(jsonOf(literalEquals(['a.b'], 1))).toEqual({ $expr: { $eq: [{ $getField: 'a.b' }, 1] } });
  });

  it('steps into each name below only where the document holds an object', () => {
    expect(jsonOf(literalEquals(['x', 'y', 'a.b'], 1))).toEqual({
      $expr: { $eq: [{ $let: { vars: { at: { $let: { vars: { at: { $getField: 'x' } }, in: keyAt('y') } } }, in: keyAt('a.b') } }, 1] },
    });
  });

  it('puts a name that starts with $ under $literal', () => {
    expect(jsonOf(literalEquals(['$a.b'], 1))).toEqual({ $expr: { $eq: [{ $getField: { $literal: '$a.b' } }, 1] } });
  });

  it.each(['0', '7', '10', '999999999'])('reads %s as an array index, or a key where the value is no array', (name) => {
    expect(jsonOf(literalEquals(['a.b', name], 1))).toEqual({
      $expr: {
        $eq: [
          {
            $let: {
              vars: { at: { $getField: 'a.b' } },
              in: { $cond: [{ $isArray: ['$$at'] }, { $arrayElemAt: ['$$at', Number(name)] }, keyAt(name)] },
            },
          },
          1,
        ],
      },
    });
  });

  it.each(['01', '1a', 'a1', '1234567890', ''])('reads %j as a key only', (name) => {
    expect(jsonOf(literalEquals(['a.b', name], 1))).toEqual({
      $expr: { $eq: [{ $let: { vars: { at: { $getField: 'a.b' } }, in: keyAt(name) } }, 1] },
    });
  });

  it('leaves a plain scalar bare and shows an int as a number', () => {
    expect(operandOf('paid')).toBe('paid');
    expect(operandOf('US$')).toBe('US$');
    expect(operandOf(true)).toBe(true);
    expect(operandOf(null)).toBeNull();
    expect(operandOf({ $numberInt: '-42' })).toBe(-42);
  });

  it('puts what an expression would evaluate under $literal, unchanged', () => {
    for (const v of ['$x', { $oid: '65f000000000000000000001' }, { $numberLong: '9007199254740993' }, { c: 1 }, ['$x']]) {
      expect(operandOf(v)).toEqual({ $literal: v });
    }
  });
});

describe('existsNode', () => {
  const plain = { kind: 'cond', field: 'a.b', op: '$exists', valType: 'boolean', value: 'true' };
  const literal = { $expr: { $ne: [{ $type: { $getField: 'a.b' } }, 'missing'] } };

  it('is a plain $exists condition when no name holds a dot', () => {
    expect(existsNode('a.b')).toEqual(plain);
  });

  it('is one raw clause when the sample only held the literal name', () => {
    expect(jsonOf(existsNode('a.b', [['a.b']]))).toEqual(literal);
  });

  it('looks in every array element, or the one object, at each level above the name', () => {
    expect(jsonOf(existsNode('items.q.r', [['items', 'q.r']]))).toEqual({
      $expr: {
        $let: {
          vars: { at: { $getField: 'items' } },
          in: {
            $anyElementTrue: {
              $map: {
                input: { $cond: [{ $isArray: ['$$at'] }, '$$at', ['$$at']] },
                in: { $ne: [{ $type: keyAt('q.r', '$$this') }, 'missing'] },
              },
            },
          },
        },
      },
    });
  });

  it('matches either field when the sample held both', () => {
    const node = existsNode('a.b', [['a.b'], ['a', 'b']]);
    if (node.kind !== 'group') throw new Error('expected a group');
    expect(node.logic).toBe('$or');
    expect(jsonOf(node.children[0])).toEqual(literal);
    expect(node.children[1]).toEqual(plain);
  });
});

describe('onlyLiteral', () => {
  it('is true only when no spelling of the row is a plain path', () => {
    expect(onlyLiteral(undefined)).toBe(false);
    expect(onlyLiteral([['a.b']])).toBe(true);
    expect(onlyLiteral([['a.b', 'c'], ['a', 'b.c']])).toBe(true);
    expect(onlyLiteral([['a.b'], ['a', 'b']])).toBe(false);
  });
});

describe('a dragged field whose name holds a dot', () => {
  const dragged = { field: 'a.b', value: 2, segments: ['a.b'] };

  it('leaves an ordinary field the condition it was', () => {
    expect(nodeFromDragged({ field: 'a.b', value: 2 })).toEqual(condFromDragged({ field: 'a.b', value: 2 }));
  });

  it('replaces a row on the nested path instead of merging into its list', () => {
    const nestedRow: CondNode = { kind: 'cond', field: 'a.b', op: '$eq', valType: 'number', value: '1' };
    expect(jsonOf(dropOnRow(nestedRow, dragged))).toEqual({ $expr: { $eq: [{ $getField: 'a.b' }, 2] } });
    expect(dropOnRow(nestedRow, { field: 'a.b', value: 2 })).toMatchObject({ op: '$in', value: '[1,2]' });
  });

  it('keeps two such clauses, through a print and a re-parse', () => {
    let text = '{}';
    for (const name of ['a.b', 'c.d']) {
      const parsed = parseFilter(text);
      if (!parsed.ok) throw new Error(parsed.reason);
      const printed = printFilter(andAtRoot(parsed.root, literalEquals([name], 1)));
      if (!printed.ok) throw new Error('blocked');
      text = printed.json;
    }
    expect(JSON.parse(text)).toEqual({
      $and: [{ $expr: { $eq: [{ $getField: 'a.b' }, 1] } }, { $expr: { $eq: [{ $getField: 'c.d' }, 1] } }],
    });
  });
});

const only = (node: FilterNode): unknown => {
  const printed = printFilter(andAtRoot({ kind: 'group', logic: '$and', children: [] }, node));
  if (!printed.ok) throw new Error(printed.problems.map((p) => p.message).join());
  return JSON.parse(printed.json);
};

describe('a dragged value a row cannot hold (#1107)', () => {
  it.each([
    ['an object', { k: { $numberInt: '1' } }],
    ['an empty object', {}],
    ['binary', { $binary: { base64: 'YWJj', subType: '00' } }],
    ['a timestamp', { $timestamp: { t: 5, i: 6 } }],
    ['a regex', { $regularExpression: { pattern: '^a/b', options: 'i' } }],
    ['an empty string', ''],
    ['NaN', { $numberDouble: 'NaN' }],
    ['a double past exact integers', { $numberDouble: '1e+300' }],
  ])('keeps %s exactly, as a raw clause', (_name, value) => {
    expect(only(nodeFromDragged({ field: 'f', value }))).toEqual({ f: { $eq: value } });
  });

  it('leaves a date no filter can carry to the row, which says so', () => {
    const node = nodeFromDragged({ field: 'f', value: { $date: { $numberLong: 'NaN' } } });
    expect(node).toMatchObject({ kind: 'cond', valType: 'date' });
  });

  const row: CondNode = { kind: 'cond', field: 'f', op: '$eq', valType: 'string', value: 'x' };
  it('replaces a row it is dropped on, since a list has no chip for it', () => {
    expect(only(dropOnRow(row, { field: 'f', value: { k: 1 } }))).toEqual({ f: { $eq: { k: 1 } } });
  });
  it('still adds an empty string to the list of the row it is dropped on', () => {
    expect(only(dropOnRow(row, { field: 'f', value: '' }))).toEqual({ f: { $in: ['x', ''] } });
  });
  it('replaces a row on another field with a clause for the empty string', () => {
    expect(only(dropOnRow({ ...row, field: 'other' }, { field: 'f', value: '' }))).toEqual({ f: { $eq: '' } });
  });
});

// A row with a blank field is one still being filled in, and prints nothing (#1108).
describe('a field whose name is blank', () => {
  it.each(['', ' '])('%j holding an empty string takes over an empty row it is dropped on', (name) => {
    // The empty row has the same blank name, which is no reason to add to its list.
    const pending: CondNode = { kind: 'cond', field: name, op: '$eq', valType: 'string', value: '' };
    expect(jsonOf(dropOnRow(pending, { field: name, value: '' }))).toEqual({ [name]: { $eq: '' } });
  });
  it.each(['', ' '])('keeps a typed clause on %j when the filter is printed again', (name) => {
    const text = JSON.stringify({ [name]: 1, b: 1 });
    const parsed = parseFilter(text);
    if (!parsed.ok) throw new Error(parsed.reason);
    const printed = printFilter(parsed.root);
    expect(printed.ok && JSON.parse(printed.json)).toEqual({ $and: [{ [name]: 1 }, { b: { $eq: 1 } }] });
  });
  it('is filtered on by a raw clause when dragged', () => {
    expect(only(nodeFromDragged({ field: '', value: 'x' }))).toEqual({ '': { $eq: 'x' } });
    expect(only(dropOnRow({ kind: 'cond', field: '', op: '$eq', valType: 'string', value: 'a' }, { field: '', value: 'x' }))).toEqual({ '': { $eq: 'x' } });
  });
  it('is found by the schema filter', () => {
    expect(only(existsNode(' '))).toEqual({ ' ': { $exists: true } });
  });
});

// A query reads a leading `$` as an operator (#1109).
describe('a field whose name starts with $', () => {
  const x = { $getField: { $literal: '$x' } };
  it('is filtered on through $getField', () => {
    expect(only(nodeFromDragged({ field: '$x', value: 1 }))).toEqual({ $expr: { $eq: [x, 1] } });
    expect(nodeFromDragged({ field: '$x.k', value: 1 })).toEqual(literalEquals(['$x', 'k'], 1));
  });
  it('stays a row when only a name below the first starts with $, which a query path takes', () => {
    expect(nodeFromDragged({ field: 'a.$k', value: 1 })).toMatchObject({ kind: 'cond', field: 'a.$k' });
  });
  it('is found by the schema filter', () => {
    expect(only(existsNode('$x'))).toEqual({ $expr: { $ne: [{ $type: x }, 'missing'] } });
    expect(existsNode('$x.k')).toEqual(existsNode('$x.k', [['$x', 'k']]));
    expect(existsNode('a.$k')).toMatchObject({ kind: 'cond' });
  });
});

// What the server answers for each name was read off a real one (#1116).
describe('pathRefusal', () => {
  it('refuses a name no path can hold, and says which kind it is', () => {
    expect(pathRefusal('sort', '$x')).toBe("MongoDB can't sort by this field: a path can't hold a name that starts with $.");
    expect(pathRefusal('index', 'a.$x')).toBe("MongoDB can't index this field: a path can't hold a name that starts with $.");
    expect(pathRefusal('hide', '')).toBe("MongoDB can't leave out this field: a path can't hold an empty name.");
    expect(pathRefusal('hide', 'a.')).toBe("MongoDB can't leave out this field: a path can't hold an empty name.");
  });
  it('refuses a name holding a dot, given its names', () => {
    expect(pathRefusal('sort', 'a.b', ['a.b'])).toBe("MongoDB can't sort by this field: it reads the dot in the name as nesting.");
  });
  it.each(['a', 'a.b', ' ', 'a$', 'a.$id', 'a.$ref', 'a.$db'])('allows %j', (path) => {
    expect(pathRefusal('sort', path)).toBeUndefined();
  });
});
