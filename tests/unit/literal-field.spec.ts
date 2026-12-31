import { describe, it, expect } from 'vitest';
import { existsNode, literalEquals, literalSegments, onlyLiteral } from '../../src/pages/Workspace/literalField';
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
