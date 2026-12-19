import type { ZodError } from 'zod';
import { invalidInputText } from './invalidInput.ts';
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

/** What one issue says: where, what is wrong, what would have been accepted. */
interface IssueText {
  input: string;
  problem: string;
  accepted: string;
}

type Side = 'max' | 'min';

/** The bound as a phrase that follows "a string of", "an array of" or "a number of". */
function boundPhrase(side: Side, limit: number | bigint, inclusive: boolean): string {
  const sign = side === 'max' ? (inclusive ? 'at most' : 'less than') : inclusive ? 'at least' : 'more than';
  return `${sign} ${limit}`;
}

/** The unit a bound counts, in the singular or plural the number needs. */
function unitOf(origin: string, limit: number | bigint): string {
  const one = limit === 1 || limit === 1n;
  if (origin === 'string') return one ? ' character' : ' characters';
  if (origin === 'array' || origin === 'set') return one ? ' item' : ' items';
  return '';
}

function boundText(side: Side, issue: { origin: string }, limit: number | bigint, inclusive: boolean): Pick<IssueText, 'problem' | 'accepted'> {
  const { origin } = issue;
  const phrase = `${boundPhrase(side, limit, inclusive)}${unitOf(origin, limit)}`;
  if (origin === 'string') {
    return { problem: side === 'max' ? 'is too long' : 'is too short', accepted: `A string of ${phrase} is accepted` };
  }
  if (origin === 'array' || origin === 'set') {
    return { problem: side === 'max' ? 'has too many items' : 'has too few items', accepted: `An array of ${phrase} is accepted` };
  }
  return { problem: side === 'max' ? 'is too large' : 'is too small', accepted: `A number ${phrase} is accepted` };
}

/** A filter, projection or sort, or one stage of a pipeline: each must be a JSON object. */
function isObjectField(path: readonly PropertyKey[]): boolean {
  if (path.length === 1) return OBJECT_FIELDS.has(String(path[0]));
  return path.length === 2 && path[0] === 'pipeline' && typeof path[1] === 'number';
}

function capitalise(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

const CONNECTION_ID_ACCEPTED = 'A Connection id from list_connections is accepted';

function isConnectionId(path: readonly PropertyKey[]): boolean {
  return path[path.length - 1] === 'connectionId';
}

/** What the schema says would have been accepted when it does not say more than the tool's own listing does. */
const SEE_SCHEMA = "The tool's inputSchema in tools/list says what is accepted";

/** What is wrong at one path, in words that hold nothing the Agent sent. */
function problemOf(issue: Issue, ctx: ZodDescribeContext): Pick<IssueText, 'problem' | 'accepted'> {
  switch (issue.code) {
    case 'too_big':
      return boundText('max', issue, issue.maximum, issue.inclusive ?? true);
    case 'too_small':
      return boundText('min', issue, issue.minimum, issue.inclusive ?? true);
    case 'invalid_type': {
      if (issue.expected === 'int') return { problem: 'is not an integer', accepted: 'An integer is accepted' };
      const accepted = isConnectionId(issue.path)
        ? CONNECTION_ID_ACCEPTED
        : `${capitalise(withArticle(issue.expected))} is accepted`;
      const sent = valueAt(ctx.input, issue.path);
      return sent === undefined ? { problem: 'is required', accepted } : { problem: `is ${kindPhrase(sent)}`, accepted };
    }
    case 'invalid_format':
      if (issue.format === 'uuid' && isConnectionId(issue.path)) {
        return { problem: 'is not a Connection id', accepted: CONNECTION_ID_ACCEPTED };
      }
      return { problem: `is not a valid ${issue.format}`, accepted: `A value in the ${issue.format} format is accepted` };
    case 'invalid_value':
      // The values are the schema's own, never the Agent's.
      return { problem: 'is not an accepted value', accepted: `One of ${issue.values.map(String).join(', ')} is accepted` };
    case 'custom':
      if (isObjectField(issue.path)) {
        return { problem: `is ${kindPhrase(valueAt(ctx.input, issue.path))}`, accepted: 'A JSON object is accepted' };
      }
      return { problem: 'is not valid', accepted: SEE_SCHEMA };
    default:
      return { problem: 'is not valid', accepted: SEE_SCHEMA };
  }
}

function describeIssue(issue: Issue, ctx: ZodDescribeContext): IssueText {
  const path = pathText(issue.path);
  const input = path === '' ? 'input' : path;
  if (issue.code === 'unrecognized_keys') {
    const shown = issue.keys.slice(0, MAX_UNKNOWN_KEYS).map((key) => echoKey(key));
    const more = issue.keys.length - shown.length;
    const names = `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`;
    const accepted = ctx.allowedKeys.length === 0 ? 'No fields are accepted' : `The fields accepted are: ${ctx.allowedKeys.join(', ')}`;
    return { input, problem: `has ${issue.keys.length === 1 ? 'the unknown field' : 'the unknown fields'} ${names}`, accepted };
  }
  return { input, ...problemOf(issue, ctx) };
}

/** Up to five issues, each `<input>: <what is wrong>. <what is accepted>.` (X27 §9.4), one after another. */
export function describeZodIssues(err: ZodError, ctx: ZodDescribeContext): string {
  return err.issues
    .slice(0, MAX_ISSUES)
    .map((issue) => {
      const text = describeIssue(issue, ctx);
      return invalidInputText(text.input, text.problem, text.accepted);
    })
    .join(' ');
}
