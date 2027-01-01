// A field whose own name holds a dot (`{ "a.b": 1 }`). A query path reads every
// dot as nesting, so `{ "a.b": 1 }` as a filter matches `a` → `b` and never that
// field. Only an aggregation expression names it, through `$getField`, so these
// filters are raw `$expr` clauses (W13 §6b).
import type { FilterNode, RawNode } from '@shared/types';

/** `names` when at least one of them holds a dot, so a dot path cannot say it; else undefined. */
export function literalSegments(names: readonly string[]): string[] | undefined {
  return names.some((n) => n.includes('.')) ? [...names] : undefined;
}

/**
 * The names of `path` when a query cannot say it because the first starts with
 * `$`, which reads as an operator there. Below the first it is a plain name.
 */
export function operatorNames(path: string): string[] | undefined {
  return path.startsWith('$') ? path.split('.') : undefined;
}

// A find sort, an index and a projection's exclusion have no `$getField`: their
// keys are always paths, so there is nothing correct to send for a name a path
// cannot hold, and the actions are off.
export type PathUse = 'sort' | 'index' | 'hide';
// Stryker disable StringLiteral: display text, asserted word for word by the unit and component specs
const REFUSED: Record<PathUse, string> = {
  sort: "MongoDB can't sort by this field",
  index: "MongoDB can't index this field",
  hide: "MongoDB can't leave out this field",
};
// Stryker restore StringLiteral

/** The fields of a DBRef, the only names starting with `$` a path takes. */
const DBREF_NAMES = new Set(['$id', '$ref', '$db']);

/**
 * Why `path` cannot be sorted by, indexed or left out, or undefined when it
 * can. `segments` is set when one of its names holds a dot (`literalSegments`).
 */
export function pathRefusal(use: PathUse, path: string, segments?: readonly string[]): string | undefined {
  if (segments) return `${REFUSED[use]}: it reads the dot in the name as nesting.`;
  const names = path.split('.');
  if (names.includes('')) return `${REFUSED[use]}: a path can't hold an empty name.`;
  if (names.some((n) => n.startsWith('$') && !DBREF_NAMES.has(n))) {
    return `${REFUSED[use]}: a path can't hold a name that starts with $.`;
  }
  return undefined;
}

/**
 * Whether a schema row stands only for fields a path cannot say. A row that
 * also merges the nested path still has a field an index can be built on.
 */
export function onlyLiteral(segmentations: readonly string[][] | undefined): boolean {
  return segmentations !== undefined && segmentations.every((names) => literalSegments(names) !== undefined);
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
 * The field `name` of the variable `at`, missing when that is not an object.
 * MongoDB documents an error for `$getField` on a scalar or an array, and one
 * such document would fail the whole query; on null it gives null, which would
 * read as a field that holds null.
 */
function keyOf(at: string, name: string): Expr {
  return { $cond: [{ $eq: [{ $type: at }, 'object'] }, getField(name, at), '$$REMOVE'] };
}

/**
 * One step down from `input`. A numeric segment is an array index or an object
 * key, depending on what the document holds there, as in a query path.
 */
function step(input: Expr, name: string): Expr {
  const key = keyOf('$$at', name);
  return {
    $let: {
      vars: { at: input },
      in: ARRAY_INDEX.test(name)
        ? { $cond: [{ $isArray: ['$$at'] }, { $arrayElemAt: ['$$at', Number(name)] }, key] }
        : key,
    },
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

/**
 * The field at `names`, a position in one document, equals `value`. `type`
 * narrows it to one BSON type, for a value the server would compare across them.
 */
export function literalEquals(names: readonly string[], value: unknown, type?: string): RawNode {
  const [first, ...rest] = names;
  const field = rest.reduce<Expr>((input, name) => step(input, name), getField(first));
  const equals = { $eq: [field, operand(value)] };
  return exprNode(type === undefined ? equals : { $and: [equals, { $eq: [{ $type: field }, type] }] });
}

/** Whether `field` holds a value at `rest`, the names below it. */
function present(field: Expr, rest: readonly string[]): Expr {
  if (rest.length === 0) return { $ne: [{ $type: field }, 'missing'] };
  const [next, ...below] = rest;
  // A schema path crosses arrays without an index, so every element is looked in.
  return {
    $let: {
      vars: { at: field },
      in: {
        $anyElementTrue: {
          $map: {
            input: { $cond: [{ $isArray: ['$$at'] }, '$$at', ['$$at']] },
            in: present(keyOf('$$this', next), below),
          },
        },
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
  // A row with a blank field prints nothing.
  const plain: FilterNode =
    path.trim() === ''
      ? { kind: 'raw', json: JSON.stringify({ [path]: { $exists: true } }) }
      : { kind: 'cond', field: path, op: '$exists', valType: 'boolean', value: 'true' };
  const operator = operatorNames(path);
  if (!segmentations) return operator ? exprNode(present(getField(operator[0]), operator.slice(1))) : plain;
  const nodes = segmentations.map((names) => (literalSegments(names) || operator ? exprNode(present(getField(names[0]), names.slice(1))) : plain));
  return nodes.length === 1 ? nodes[0] : { kind: 'group', logic: '$or', children: nodes };
}
