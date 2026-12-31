import { describe, it, expect } from 'vitest';
import { existsNode, literalEquals, literalSegments } from '../../src/pages/Workspace/literalField';
import { condFromDragged, dropOnRow, nodeFromDragged } from '../../src/pages/Workspace/builder';
import { andAtRoot, parseFilter, printFilter, type CondNode, type FilterNode } from '../../src/pages/Workspace/filterTree';

const jsonOf = (node: FilterNode): unknown => {
  if (node.kind !== 'raw') throw new Error(`expected a raw node, got ${node.kind}`);
  return JSON.parse(node.json);
};
const operandOf = (value: unknown): unknown =>
  (jsonOf(literalEquals(['a.b'], value)) as { $expr: { $eq: unknown[] } }).$expr.$eq[1];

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

  it('nests one $getField per name', () => {
    expect(jsonOf(literalEquals(['x', 'a.b'], 1))).toEqual({
      $expr: { $eq: [{ $getField: { field: 'a.b', input: { $getField: 'x' } } }, 1] },
    });
  });

  it('puts a name that starts with $ under $literal', () => {
    expect(jsonOf(literalEquals(['$a.b'], 1))).toEqual({ $expr: { $eq: [{ $getField: { $literal: '$a.b' } }, 1] } });
  });

  it.each(['0', '7', '10', '999999999'])('reads %s as an array index, or a key where the value is no array', (name) => {
    const input = { $getField: 'a.b' };
    expect(jsonOf(literalEquals(['a.b', name], 1))).toEqual({
      $expr: {
        $eq: [
          { $cond: [{ $isArray: [input] }, { $arrayElemAt: [input, Number(name)] }, { $getField: { field: name, input } }] },
          1,
        ],
      },
    });
  });

  it.each(['01', '1a', 'a1', '1234567890', ''])('reads %j as a key only', (name) => {
    expect(jsonOf(literalEquals(['a.b', name], 1))).toEqual({
      $expr: { $eq: [{ $getField: { field: name, input: { $getField: 'a.b' } } }, 1] },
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

describe('literalEquals with null below another field', () => {
  it('also requires the parent not to be null itself', () => {
    expect(jsonOf(literalEquals(['x', 'a.b'], null))).toEqual({
      $expr: {
        $and: [
          { $eq: [{ $getField: { field: 'a.b', input: { $getField: 'x' } } }, null] },
          { $ne: [{ $type: { $getField: 'x' } }, 'null'] },
        ],
      },
    });
    // The parent is everything above the last name, not just the first one.
    const parent = { $getField: { field: 'y', input: { $getField: 'x' } } };
    expect(jsonOf(literalEquals(['x', 'y', 'a.b'], null))).toEqual({
      $expr: {
        $and: [
          { $eq: [{ $getField: { field: 'a.b', input: parent } }, null] },
          { $ne: [{ $type: parent }, 'null'] },
        ],
      },
    });
    expect(jsonOf(literalEquals(['a.b'], null))).toEqual({ $expr: { $eq: [{ $getField: 'a.b' }, null] } });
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
    const items = { $getField: 'items' };
    expect(jsonOf(existsNode('items.q.r', [['items', 'q.r']]))).toEqual({
      $expr: {
        $anyElementTrue: {
          $map: {
            input: { $cond: [{ $isArray: [items] }, items, [items]] },
            in: {
              $and: [
                { $eq: [{ $type: '$$this' }, 'object'] },
                { $ne: [{ $type: { $getField: { field: 'q.r', input: '$$this' } } }, 'missing'] },
              ],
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
