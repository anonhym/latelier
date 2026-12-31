// A field whose own name holds a dot (`{ "a.b": 1 }`). A query path reads every
// dot as nesting, so `{ "a.b": 1 }` as a filter matches `a` → `b` and never that
// field. Only an aggregation expression names it, through `$getField`, so these
// filters are raw `$expr` clauses (W13 §6b).
import type { CondNode, FilterNode, RawNode } from '@shared/types';

/** `names` when at least one of them holds a dot, so a dot path cannot say it; else undefined. */
export function literalSegments(names: readonly string[]): string[] | undefined {
  return names.some((n) => n.includes('.')) ? [...names] : undefined;
}

type Expr = unknown;

/** `$getField` takes a name that starts with `$` only as a `$literal`. */
function getField(name: string, input?: Expr): Expr {
  const field = name.startsWith('$') ? { $literal: name } : name;
  return { $getField: input === undefined ? field : { field, input } };
}

/** An array index as MongoDB reads one in a path; nine digits keep it inside an int32. */
const ARRAY_INDEX = /^(0|[1-9]\d{0,8})$/;

/**
 * One step down from `input`. A numeric segment is an array index or an object
 * key, depending on what the document holds there, as in a query path. The
 * guard is needed: `$arrayElemAt` on a non-array fails the whole query.
 */
function step(input: Expr, name: string): Expr {
  if (!ARRAY_INDEX.test(name)) return getField(name, input);
  return {
    $cond: [{ $isArray: [input] }, { $arrayElemAt: [input, Number(name)] }, getField(name, input)],
  };
}

/**
 * `value` (canonical EJSON, as the result views hold it) as an expression
 * operand. Anything an expression could read as code, a `$`-led string or an
 * object, goes under `$literal`.
 */
function operand(value: unknown): Expr {
  if (typeof value === 'string') return value.startsWith('$') ? { $literal: value } : value;
  if (typeof value !== 'object' || value === null) return value;
  const int = (value as Record<string, unknown>).$numberInt;
  // Equal to every other numeric type on the server, and easier to read and edit.
  return typeof int === 'string' ? Number(int) : { $literal: value };
}

function exprNode(expr: Expr): RawNode {
  return { kind: 'raw', json: JSON.stringify({ $expr: expr }) };
}

/** The field at `names`, a position in one document, equals `value`. */
export function literalEquals(names: readonly string[], value: unknown): RawNode {
  const at = ([first, ...rest]: readonly string[]) => rest.reduce<Expr>((input, name) => step(input, name), getField(first));
  const equals = { $eq: [at(names), operand(value)] };
  if (value !== null || names.length === 1) return exprNode(equals);
  // `$getField` on null gives null too, so a null parent would match as if it held the field.
  return exprNode({ $and: [equals, { $ne: [{ $type: at(names.slice(0, -1)) }, 'null'] }] });
}

function existsIn(input: Expr | undefined, names: readonly string[]): Expr {
  const [name, ...rest] = names;
  const field = getField(name, input);
  if (rest.length === 0) return { $ne: [{ $type: field }, 'missing'] };
  // A schema path crosses arrays without an index, so every element is looked
  // in. `$getField` on null gives null, not missing, hence the object check.
  return {
    $anyElementTrue: {
      $map: {
        input: { $cond: [{ $isArray: [field] }, field, [field]] },
        in: { $and: [{ $eq: [{ $type: '$$this' }, 'object'] }, existsIn('$$this', rest)] },
      },
    },
  };
}

/**
 * "This field is present", for a schema row. The row merges every way the
 * sample spelled `path`; `segmentations` lists them when one holds a literal
 * dot, and the filter then matches any of them, as the row's frequency counts.
 */
export function existsNode(path: string, segmentations?: readonly string[][]): FilterNode {
  const plain: CondNode = { kind: 'cond', field: path, op: '$exists', valType: 'boolean', value: 'true' };
  if (!segmentations) return plain;
  const nodes = segmentations.map((names) => (literalSegments(names) ? exprNode(existsIn(undefined, names)) : plain));
  return nodes.length === 1 ? nodes[0] : { kind: 'group', logic: '$or', children: nodes };
}
