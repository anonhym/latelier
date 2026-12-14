import type { ZodError } from 'zod';
import { echoKey } from './safeText.ts';

/**
 * Turns a schema failure into field-level text an Agent can act on (X27 §17.2).
 * It reads each issue's fixed fields (code, bounds, expected type, format) and
 * the tool's own schema, never the issue's `message`, which can quote the value
 * the Agent sent. What the Agent sent is read from its own input, only to say
 * what kind of value it was, never to repeat it.
 */

export interface ZodDescribeContext {
  /** The arguments exactly as the Agent sent them. */
  input: unknown;
  /** The tool's own field names, for an unknown-field answer. */
  allowedKeys: readonly string[];
}

/** Unknown field names listed in one issue; the rest are counted. */
export const MAX_UNKNOWN_KEYS = 10;

/** Issues listed in one answer. */
export const MAX_ISSUES = 5;

type Issue = ZodError['issues'][number];

/** The fields a tool takes as one JSON object each. */
const OBJECT_FIELDS: ReadonlySet<string> = new Set(['filter', 'projection', 'sort']);

/** `pipeline[3].a`: an array index in brackets, as the guards write it, a name after a dot. */
function pathText(path: readonly PropertyKey[]): string {
  return path.reduce<string>((text, part) => {
    if (typeof part === 'number') return `${text}[${part}]`;
    const name = echoKey(String(part));
    return text === '' ? name : `${text}.${name}`;
  }, '');
}

/** What the Agent sent at `path`, or undefined when it sent nothing there. */
function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  let node = input;
  for (const part of path) {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    node = (node as Record<PropertyKey, unknown>)[part];
  }
  return node;
}

function withArticle(noun: string): string {
  return /^[aeiou]/.test(noun) ? `an ${noun}` : `a ${noun}`;
}

/** The kind of value the Agent sent, as a phrase: `a string`, `an array`, `null`. */
function kindPhrase(value: unknown): string {
  if (value === null) return 'null';
  return withArticle(Array.isArray(value) ? 'array' : typeof value);
}

function bound(side: 'max' | 'min', origin: string, limit: number | bigint, inclusive: boolean): string {
  const sign = side === 'max' ? (inclusive ? 'at most' : 'less than') : inclusive ? 'at least' : 'more than';
  if (origin === 'string') return `must be ${sign} ${limit} ${limit === 1 ? 'character' : 'characters'}`;
  if (origin === 'array' || origin === 'set') return `must have ${sign} ${limit} ${limit === 1 ? 'item' : 'items'}`;
  return `must be ${sign} ${limit}`;
}

/** A filter, projection or sort, or one stage of a pipeline: each must be a JSON object. */
function isObjectField(path: readonly PropertyKey[]): boolean {
  if (path.length === 1) return OBJECT_FIELDS.has(String(path[0]));
  return path.length === 2 && path[0] === 'pipeline' && typeof path[1] === 'number';
}

/** What is wrong at one path, in words that hold nothing the Agent sent. */
function problemOf(issue: Issue, ctx: ZodDescribeContext): string {
  switch (issue.code) {
    case 'too_big':
      return bound('max', issue.origin, issue.maximum, issue.inclusive ?? true);
    case 'too_small':
      return bound('min', issue.origin, issue.minimum, issue.inclusive ?? true);
    case 'invalid_type': {
      if (issue.expected === 'int') return 'must be an integer';
      if (valueAt(ctx.input, issue.path) === undefined) return `required ${issue.expected}`;
      return `must be ${withArticle(issue.expected)}`;
    }
    case 'invalid_format':
      if (issue.format === 'uuid' && issue.path[issue.path.length - 1] === 'connectionId') {
        return 'must be a Connection id from list_connections';
      }
      return issue.code;
    case 'custom':
      if (isObjectField(issue.path)) return `must be a JSON object, not ${kindPhrase(valueAt(ctx.input, issue.path))}`;
      return issue.code;
    default:
      return issue.code;
  }
}

function describeIssue(issue: Issue, ctx: ZodDescribeContext): string {
  const path = pathText(issue.path);
  if (issue.code === 'unrecognized_keys') {
    const shown = issue.keys.slice(0, MAX_UNKNOWN_KEYS).map((key) => echoKey(key));
    const more = issue.keys.length - shown.length;
    const names = `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    const allowed = ctx.allowedKeys.length === 0 ? '' : `; allowed: ${ctx.allowedKeys.join(', ')}`;
    return `${path === '' ? '' : `${path}: `}unknown field ${names}${allowed}`;
  }
  return `${path === '' ? 'input' : path}: ${problemOf(issue, ctx)}`;
}

/** Up to five issues, `<path>: <what is wrong>`, joined by semicolons. */
export function describeZodIssues(err: ZodError, ctx: ZodDescribeContext): string {
  return err.issues
    .slice(0, MAX_ISSUES)
    .map((issue) => describeIssue(issue, ctx))
    .join('; ');
}
