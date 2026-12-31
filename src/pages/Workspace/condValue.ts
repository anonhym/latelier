// Pure helpers behind the filter tree's type-aware value editors (W15 §14.3).
// A condition's value is always text (`CondNode.value`); these convert between
// that text and what each editor shows, without React.
import type { CondNode, SchemaSampleEntry, ValType } from '@shared/types';
import { FIELD_OPS } from './builder';
import { checkFieldType, inferType, type TypeWarning } from './schemaSummary';
import { formatClock, formatDay, wallTimeToDate, type TimeZone } from '../../utils/dateTime';
import { SIMPLE_OPS, coerceArrayElementWire, parseJsonArrayLenient } from './filterTree';

export type DatePresetId = 'now' | 'startOfToday' | '7d' | '30d' | 'startOfMonth';

export const DATE_PRESETS: { id: DatePresetId; label: string }[] = [
  { id: 'now', label: 'Now' },
  { id: 'startOfToday', label: 'Start of today' },
  { id: '7d', label: '7 days ago' },
  { id: '30d', label: '30 days ago' },
  { id: 'startOfMonth', label: 'Start of this month' },
];

const DAY_MS = 86_400_000;

/**
 * The ISO timestamp a date preset stands for at `now`. "N days ago" is exact
 * elapsed time; the day and month boundaries are midnight in the zone dates
 * are shown in, which is what a person means by "today".
 */
export function datePresetValue(id: DatePresetId, now: Date, timeZone: TimeZone): string {
  switch (id) {
    case 'now':
      return now.toISOString();
    case 'startOfToday':
      return wallInputToIso(`${formatDay(now, timeZone)}T00:00`, timeZone);
    case '7d':
      return new Date(now.getTime() - 7 * DAY_MS).toISOString();
    case '30d':
      return new Date(now.getTime() - 30 * DAY_MS).toISOString();
    case 'startOfMonth':
      return wallInputToIso(`${formatDay(now, timeZone).slice(0, -2)}01T00:00`, timeZone);
  }
}

/** A `datetime-local` input's text, read as a time in `timeZone`, as a UTC ISO timestamp; `''` when it isn't a date. */
export function wallInputToIso(v: string, timeZone: TimeZone): string {
  return wallTimeToDate(v, timeZone)?.toISOString() ?? '';
}

/** An ISO timestamp as a `datetime-local` input's `YYYY-MM-DDTHH:mm` in `timeZone`; `''` when it isn't a date. */
export function isoToWallInput(iso: string, timeZone: TimeZone): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : `${formatDay(d, timeZone)}T${formatClock(d, timeZone)}`;
}

export type Chip = string | number | boolean | null;

function isChip(v: unknown): v is Chip {
  if (typeof v === 'number') {
    // An integer past 2^53 has already been rounded by `JSON.parse`; writing
    // it back from a chip would send the rounded number. The text input
    // keeps the digits the user typed.
    return !Number.isInteger(v) || Number.isSafeInteger(v);
  }
  return v === null || typeof v === 'string' || typeof v === 'boolean';
}

/**
 * The chips a `$in` / `$nin` / `$all` value of a `valType` row shows, or
 * `null` when the value holds something a chip can't show faithfully (a
 * sub-document, an EJSON sentinel, text that isn't a JSON array, anything but
 * text in a text-typed row), which keeps the text input. A text row reads
 * every typed chip as text, so its `1` or `null` would come back as `"1"` or
 * `"null"` after the next edit.
 */
export function chipsFromValue(value: string, valType: ValType): Chip[] | null {
  if (value.trim() === '') return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  }
  // Stryker disable next-line BlockStatement: emptied, the catch leaves
  // `parsed` undefined, which the `Array.isArray` check below refuses the
  // same way — the early return only says so sooner.
  catch {
    return null;
  }
  if (!Array.isArray(parsed) || !parsed.every(isChip)) return null;
  return TEXT_CHIP_TYPES.has(valType) && !parsed.every((el) => typeof el === 'string') ? null : parsed;
}

// Two digit runs that can't be re-split against each other: no super-linear
// backtracking on a long run of digits.
const NUMBER_TEXT = /^-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/;

/**
 * Row types whose list elements are text the row's type wraps on the wire
 * (`{$oid}`, `{$numberLong}`, …). Reading `007`, a 19-digit long or an
 * all-digit ObjectId as a JS number first would lose digits before the
 * wrapping ever saw them.
 */
const TEXT_CHIP_TYPES: ReadonlySet<ValType> = new Set<ValType>(['string', 'objectid', 'long', 'decimal', 'date']);

/**
 * What a typed chip means for a row of `valType`. In a text-typed row it is
 * the text itself. Elsewhere it is a number, `true` / `false` / `null`, or a
 * string. Quoting (`"42"`) asks for the string either way.
 */
export function parseChipText(t: string, valType: ValType): Chip {
  const s = t.trim();
  if (TEXT_CHIP_TYPES.has(valType)) return jsonString(s) ?? s;
  if (NUMBER_TEXT.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null') return null;
  return jsonString(s) ?? s;
}

/** `s` read as a JSON string literal, or `null` when it is any other text. */
function jsonString(s: string): string | null {
  let v: unknown;
  try {
    v = JSON.parse(s);
  }
  // Stryker disable next-line BlockStatement: emptied, the catch leaves `v`
  // undefined, which the `typeof` check below turns into the same `null`.
  catch {
    return null;
  }
  return typeof v === 'string' ? v : null;
}

/** A chip's label in a row of `valType`: quoted only when the bare text would read back as something else. */
export function chipText(el: Chip, valType: ValType): string {
  // String(-0) is '0', which reads back as +0: keep the sign the user typed.
  if (typeof el !== 'string') return Object.is(el, -0) ? '-0' : String(el);
  return parseChipText(el, valType) === el ? el : JSON.stringify(el);
}

export function valueFromChips(els: Chip[]): string {
  return JSON.stringify(els);
}

/** The `inferType` name of what a scalar `valType` sends; types with no single answer are absent. */
const INFER_TYPE_OF: Partial<Record<ValType, string>> = {
  string: 'string',
  number: 'number',
  long: 'long',
  decimal: 'decimal',
  boolean: 'boolean',
  date: 'date',
  objectid: 'objectid',
};

const NUMBER_FAMILY: ReadonlySet<string> = new Set(['number', 'long', 'decimal']);

/** The `inferType` of what a condition's value sends, or `null` where a type comparison means nothing. */
function sentType(cond: CondNode): string | null {
  if (SIMPLE_OPS.has(cond.op)) return INFER_TYPE_OF[cond.valType] ?? null;
  if (cond.op !== '$in' && cond.op !== '$nin') return null;
  const first = parseJsonArrayLenient(cond.value)
    .map((el) => coerceArrayElementWire(el, cond.valType))
    .find((el) => el !== null);
  return first === undefined ? null : inferType(first);
}

/**
 * W15 §14.7 — does a condition's value disagree with the type the sampled
 * documents hold for its field? Advisory: it never blocks printing.
 *
 * Silent wherever the comparison means nothing: an operator that doesn't
 * compare a value (`$exists`, `$type`, `$regex`, `$all`, …), a `null` /
 * `regex` / array value, a field the sample shows as an array (it matches by
 * element), and number against long or decimal (MongoDB compares them as
 * numbers).
 */
export function condTypeWarning(
  entriesByPath: ReadonlyMap<string, SchemaSampleEntry>,
  cond: CondNode,
): TypeWarning | null {
  const field = cond.field.trim();
  const actual = sentType(cond);
  if (field === '' || actual === null) return null;
  const warning = checkFieldType(entriesByPath, field, actual);
  if (!warning || warning.expectedType === 'array') return null;
  if (NUMBER_FAMILY.has(warning.expectedType) && NUMBER_FAMILY.has(actual)) return null;
  return warning;
}

/** The value types a condition can take, in the order the type menu lists them. */
export const VAL_TYPES: ValType[] = [
  'string',
  'number',
  'long',
  'decimal',
  'boolean',
  'date',
  'null',
  'regex',
  'objectid',
  'array',
];

/**
 * What the row patches when its value type changes: the type, and the operator
 * if the new type does not offer the current one.
 */
export function valTypePatch(node: CondNode, valType: ValType): Partial<CondNode> {
  const nextOps = FIELD_OPS[valType] ?? FIELD_OPS.string;
  // Stryker disable next-line StringLiteral: every FIELD_OPS list is non-empty,
  // so `nextOps[0]` is always set and this `?? '$eq'` is unreachable.
  const op = (nextOps as readonly string[]).includes(node.op) ? node.op : (nextOps[0] ?? '$eq');
  return { valType, op };
}

/**
 * The shape of a row's value area, decided by the row's type and operator and
 * never by what is typed in it, so typing cannot change the row's layout:
 * `box` is a value box on its own line, `exists` and `boolean` are a two-way
 * switch beside the operator, and `none` has nothing to enter.
 */
export type CondValueKind = 'box' | 'exists' | 'boolean' | 'none';

export function condValueKind(node: Pick<CondNode, 'op' | 'valType'>): CondValueKind {
  if (node.op === '$exists') return 'exists';
  if (node.valType === 'null') return 'none';
  if (node.valType === 'boolean' && SIMPLE_OPS.has(node.op)) return 'boolean';
  return 'box';
}
