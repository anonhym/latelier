// The values behind a schema row (W16 §17). They are user data: held in
// renderer memory only and never part of `SchemaSampleEntry`, which is saved
// with the tab.
import type { FilterNode } from '@shared/types';
import type { TimeZone } from '../../utils/dateTime';
import { toShownMongosh } from '../../utils/copyFormat';
import { isExactSentinel, isOutOfRangeDate } from '../../utils/ejson';
import { isSecretFieldPath } from '../../utils/secretFieldPath';
import { literalEquals, literalSegments, operatorNames } from './literalField';
import { inferType, isEjsonWrapper, isObject } from './schemaSummary';

const TOP = 5;
const SAMPLES = 5;
const LONG_TEXT = 80;
const LONG_PRINTED = 120;

export interface SampledValue {
  /** The value as the sample held it (canonical EJSON). Absent for a list inside a list. */
  value?: unknown;
  count: number;
  /** Every way the sample spelled the field names down to this value. */
  spellings: string[][];
  /**
   * Every arrangement of lists around it, as how many field names come before
   * each list: `[]` for none, `[1, 2]` for an element of `b` in `{ a: [{ b: [1] }] }`.
   */
  lists: number[][];
  /** Documents holding it, the first few only: enough to pick samples from different ones. */
  docs: number[];
}

export interface FieldValues {
  /** Occurrences counted: the denominator of every share. */
  total: number;
  /** Some value came out of a list, so the panel lists elements. */
  list: boolean;
  /** Keyed by the value's JSON, so `1` and `"1"` differ; in sample order. */
  values: Map<string, SampledValue>;
}

/** No JSON text starts this way, so a list inside a list shares no key with a value. */
const NESTED_LIST = '[…]';

function holdsSecretName(v: unknown): boolean {
  if (typeof v !== 'object' || v === null) return false;
  return Object.entries(v).some(([key, inner]) => isSecretFieldPath(key) || holdsSecretName(inner));
}

/**
 * Every listable value of every field in the sample, by dotted path. Walks the
 * documents as `summarizeSchema` does, except that a secret-named path is not
 * entered at all: nothing at or under it is read, let alone kept.
 */
export function sampleValues(docs: readonly unknown[]): Map<string, FieldValues> {
  const out = new Map<string, FieldValues>();

  const add = (path: string, names: string[], value: unknown, doc: number, lists: number[], element: boolean) => {
    const nested = Array.isArray(value);
    // An object is not a value: its fields have their own rows. A value that
    // reads as one (Code with a scope, a sub-document spelled like a sentinel)
    // can still hold secret names, which the path rule never sees.
    if (!nested && isObject(value) && (!isExactSentinel(value) || holdsSecretName(value))) return;
    let field = out.get(path);
    if (!field) {
      field = { total: 0, list: false, values: new Map() };
      out.set(path, field);
    }
    const key = nested ? NESTED_LIST : String(JSON.stringify(value));
    let seen = field.values.get(key);
    if (!seen) {
      // A nested list is not kept: it may hold objects with secret names.
      seen = { ...(nested ? {} : { value }), count: 0, spellings: [], lists: [], docs: [] };
      field.values.set(key, seen);
    }
    field.total += 1;
    seen.count += 1;
    if (element) field.list = true;
    if (!seen.lists.some((l) => l.join() === lists.join())) seen.lists.push(lists);
    if (!seen.spellings.some((s) => s.join('\0') === names.join('\0'))) seen.spellings.push(names);
    // At most SAMPLES - 1 documents are taken before a value is considered, so
    // SAMPLES of its own always leave it one.
    // Stryker disable next-line ConditionalExpression,EqualityOperator: a longer list picks the same samples; the cap only bounds memory.
    if (seen.docs.length < SAMPLES && seen.docs[seen.docs.length - 1] !== doc) seen.docs.push(doc);
  };

  const walk = (parents: string[], node: Record<string, unknown>, doc: number, lists: number[]) => {
    for (const [key, v] of Object.entries(node)) {
      const names = [...parents, key];
      const path = names.join('.');
      if (isSecretFieldPath(path)) continue;
      if (Array.isArray(v)) {
        const inside = [...lists, names.length];
        for (const item of v) add(path, names, item, doc, inside, true);
        if (isObject(v[0])) {
          for (const item of v) {
            if (isObject(item) && !isEjsonWrapper(item)) walk(names, item, doc, inside);
          }
        }
        continue;
      }
      add(path, names, v, doc, lists, false);
      if (isObject(v) && !isEjsonWrapper(v)) walk(names, v, doc, lists);
    }
  };

  docs.forEach((d, i) => {
    if (isObject(d)) walk([], d, i, []);
  });
  return out;
}

export interface ValuesSummary {
  /** Up to five, most frequent first, ties in sample order. Empty when no value occurs twice. */
  common: SampledValue[];
  /** Distinct values not in `common`. */
  more: number;
  /** Up to five values not in `common`, each from a different document. */
  samples: SampledValue[];
  allDifferent: boolean;
}

export function summarizeValues(field: FieldValues): ValuesSummary {
  const all = [...field.values.values()];
  const allDifferent = all.length > 1 && all.every((v) => v.count === 1);
  // `sort` is stable, so ties keep sample order.
  const common = allDifferent ? [] : [...all].sort((a, b) => b.count - a.count).slice(0, TOP);
  const listed = new Set(common);
  const used = new Set<number>();
  const samples: SampledValue[] = [];
  for (const v of all) {
    if (samples.length === SAMPLES) break;
    if (listed.has(v)) continue;
    const doc = v.docs.find((d) => !used.has(d));
    if (doc === undefined) continue;
    used.add(doc);
    samples.push(v);
  }
  return { common, more: allDifferent ? 0 : all.length - common.length, samples, allDifferent };
}

/** `text` cut to `max` characters, never through a surrogate pair. */
function cut(text: string, max: number): string | undefined {
  const chars = Array.from(text);
  return chars.length > max ? chars.slice(0, max).join('') : undefined;
}

const UUID_SUBTYPE = '04';

/** A Binary by what it is, never by its bytes; a UUID as one. */
function binaryText(binary: { base64?: unknown; subType?: unknown }): string {
  const base64 = typeof binary.base64 === 'string' ? binary.base64 : '';
  const subType = String(binary.subType);
  // Stryker disable next-line ConditionalExpression: only guards `atob`, which the UUID specs reach with valid text.
  const readable = /^[A-Za-z0-9+/]*={0,2}$/.test(base64);
  const bytes = Math.floor((base64.replace(/=/g, '').length * 3) / 4);
  if (subType === UUID_SUBTYPE && bytes === 16 && readable) {
    const hex = Array.from(atob(base64), (c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
    return `UUID("${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}")`;
  }
  return `Binary, subtype ${subType}, ${bytes.toLocaleString('en-US')} ${bytes === 1 ? 'byte' : 'bytes'}`;
}

/** How one value reads in the panel, in Shell Syntax (W16 §17.2). */
export function valueText(v: SampledValue, timeZone: TimeZone): string {
  if (!('value' in v)) return NESTED_LIST;
  const { value } = v;
  if (typeof value === 'string') {
    const head = cut(value, LONG_TEXT);
    if (head === undefined) return JSON.stringify(value);
    return `${JSON.stringify(head)}… (${Array.from(value).length.toLocaleString('en-US')} characters)`;
  }
  if (isObject(value) && isObject(value.$binary)) return binaryText(value.$binary);
  const printed = toShownMongosh(value, timeZone).replace(/\n\s*/g, ' ');
  const head = cut(printed, LONG_PRINTED);
  return head === undefined ? printed : `${head}…`;
}

/** Numbers compare across types on the server, so a number's filter names its type too. */
const NUMBER_TYPES: Record<string, string> = {
  $numberInt: 'int',
  $numberLong: 'long',
  $numberDouble: 'double',
  $numberDecimal: 'decimal',
};

function numberType(value: unknown): string | undefined {
  return isObject(value) ? NUMBER_TYPES[Object.keys(value)[0]!] : undefined;
}

function rawClause(path: string, clause: unknown): FilterNode {
  return { kind: 'raw', json: JSON.stringify({ [path]: clause }) };
}

function either(nodes: FilterNode[]): FilterNode {
  return nodes.length === 1 ? nodes[0]! : { kind: 'group', logic: '$or', children: nodes };
}

const NOT_A_LIST = { $not: { $type: 'array' } };

/**
 * The query for a number below `names[from]`, one `$elemMatch` per list on the
 * way: `$eq` and `$type` on a dotted path can each be met by a different
 * element. `listDepths` holds every depth the sample saw a list at; one this
 * arrangement does not have is ruled out, or its elements could mix the same way.
 */
function numberQuery(
  names: string[],
  typed: Record<string, unknown>,
  lists: number[],
  listDepths: ReadonlySet<number>,
  from = 0,
): Record<string, unknown> {
  const next = lists.find((depth) => depth > from);
  const end = next ?? names.length;
  // Entries, not assignments: a field may be called `__proto__`.
  const query: [string, unknown][] = [];
  for (let depth = from + 1; depth < end; depth++) {
    if (listDepths.has(depth)) query.push([names.slice(from, depth).join('.'), NOT_A_LIST]);
  }
  let clause: Record<string, unknown> = { ...typed, ...NOT_A_LIST };
  if (next === names.length) clause = { $elemMatch: typed };
  else if (next !== undefined) clause = { $elemMatch: numberQuery(names, typed, lists, listDepths, next) };
  query.push([names.slice(from, end).join('.'), clause]);
  return Object.fromEntries(query);
}

function exactNode(path: string, v: SampledValue): FilterNode {
  const { value } = v;
  const type = numberType(value);
  if (type) {
    // Only a plain spelling gets here, so the path splits into its field names.
    const names = path.split('.');
    const depths = new Set(v.lists.flat());
    const typed = { $eq: value, $type: type };
    return either(
      v.lists.map((lists) => ({ kind: 'raw', json: JSON.stringify(numberQuery(names, typed, lists, depths)) })),
    );
  }
  // `{ f: null }` would also match the documents without `f`.
  if (value === null) return rawClause(path, { $type: 'null' });
  // A bare regex is a pattern match, not equality.
  return rawClause(path, inferType(value) === 'regex' ? { $eq: value } : value);
}

/**
 * "This field holds this value", or undefined when no filter can say it: a
 * list inside a list, an `undefined`, a date main refuses to read, or a value
 * in or under a list with a name a query path cannot hold.
 */
export function valueFilterNode(path: string, v: SampledValue): FilterNode | undefined {
  if (!('value' in v)) return undefined;
  if (isObject(v.value) && ('$undefined' in v.value || isOutOfRangeDate(v.value))) return undefined;
  const nodes: FilterNode[] = [];
  let plain = false;
  for (const names of v.spellings) {
    if (literalSegments(names) || operatorNames(path)) {
      // `$getField` does not cross a list.
      if (v.lists.some((l) => l.length > 0)) return undefined;
      nodes.push(literalEquals(names, v.value, numberType(v.value)));
    } else if (!plain) {
      plain = true;
      nodes.push(exactNode(path, v));
    }
  }
  return either(nodes);
}
