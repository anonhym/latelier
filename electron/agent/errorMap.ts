import { BSON, MongoError, MongoNetworkError, MongoServerSelectionError, MongoTopologyClosedError } from 'mongodb';
import { ZodError } from 'zod';
import { isMaxTimeMSExpired } from '../mongo/errors.ts';
import { AGENT_OPEN_TIMEOUT_MS, MAX_OPEN_QUERY_REQUESTS, MAX_QUEUE_WAIT_MS, MAX_RUNNING, MAX_WAITING } from './agentLimits.ts';
import { invalidInputText } from './invalidInput.ts';
import { misspeltSentence, misspeltToken, type Misspelt } from './misspeltOperator.ts';
import { hintFor, safeCodeName } from './serverHints.ts';
import { describeZodIssues, type ZodDescribeContext } from './zodDescribe.ts';
import { buildAppLink } from '../links/appLink.ts';

/** The stable codes an Agent can see (X27 §9.4). */
export const AGENT_ERROR_CODES = [
  'NOT_SHARED',
  'NOT_OPEN',
  'ACCESS_OFF',
  'NAMESPACE_DENIED',
  'STAGE_NOT_ALLOWED',
  'JS_NOT_ALLOWED',
  'INVALID_INPUT',
  'BUSY',
  'TIMEOUT',
  'CANCELLED',
  'UNREACHABLE',
  'INTERNAL',
  'DB_ERROR',
  // X28 §4.1: refusals of propose_reference_rule.
  'PROPOSAL_DECLINED',
  'ALREADY_CONFIGURED',
  'PROPOSAL_LIMIT',
  // X31 §5.4: submit_notes refuses a Note the value scan flags.
  'NOTE_HAS_VALUE',
  // X28 §4.4: refusals of show_query.
  'QUERY_DECLINED',
  'QUERY_LIMIT',
] as const;

export type AgentErrorCode = (typeof AGENT_ERROR_CODES)[number];

/**
 * What an Agent Read Log row records as the outcome. `INPUT_REQUIRED` marks a
 * call that paused to ask the user to open its Connection (X29 §5): a row of
 * its own, never an error an Agent receives.
 */
export type AgentOutcome = 'ok' | 'INPUT_REQUIRED' | AgentErrorCode;

const DEFAULT_MESSAGES: Record<AgentErrorCode, string> = {
  // The same text for an unknown id and an unshared Connection, so an Agent cannot learn that an id exists.
  NOT_SHARED: 'No shared Connection has this id. Call list_connections for the ids you can use.',
  // X27 §16.6: the refusal raised a Connection request the user sees in L'Atelier.
  NOT_OPEN:
    "This Connection is not open. L'Atelier has asked the user to open it. Call list_connections to see when its state is \"available\", or ask the user to tell you when it is open.",
  ACCESS_OFF: 'This Agent Token is no longer valid, or Agent Access is off.',
  NAMESPACE_DENIED: 'The admin, local and config databases and system.* collections are never readable by Agents.',
  STAGE_NOT_ALLOWED: 'This pipeline stage is not allowed.',
  JS_NOT_ALLOWED: 'Server-side JavaScript operators are not allowed. Use $expr instead.',
  INVALID_INPUT: invalidInputText('input', 'is not valid', "The tool's inputSchema in tools/list says what is accepted"),
  BUSY: `Too many Agent operations on this Connection: ${MAX_RUNNING} run at once and up to ${MAX_WAITING} more wait. Try again in a few seconds.`,
  TIMEOUT:
    'Stopped after 10 s (maxTimeMS). Narrow the filter, add a limit, or call explain_find or explain_aggregate to check for a COLLSCAN; list_indexes shows the indexes a query can use.',
  CANCELLED: 'The client cancelled this call.',
  UNREACHABLE: "L'Atelier could not reach this Connection's server. Ask the user to check the Connection in L'Atelier.",
  INTERNAL: "L'Atelier hit an internal error; this is not caused by your input. The user can find details in L'Atelier's log.",
  DB_ERROR: 'The database rejected the operation.',
  PROPOSAL_DECLINED: 'The user declined this relation. Do not propose it again.',
  // Names no rule: an Agent learns that the field is covered, not by what.
  ALREADY_CONFIGURED: 'A Reference Rule already covers this source field.',
  PROPOSAL_LIMIT: 'This Agent already has 20 open Proposals. Wait until the user decides some of them.',
  NOTE_HAS_VALUE: 'A Note, or a name or field path it sits on, holds what looks like a value copied from the data. Notes describe data and must not contain it.',
  QUERY_DECLINED: 'The user declined to look at this query, and it stays declined until L\'Atelier restarts. Do not show it again.',
  QUERY_LIMIT: `This session already has ${MAX_OPEN_QUERY_REQUESTS} queries waiting for the user. Wait until the user opens or declines some of them.`,
};

/** A call that waited its whole turn for a slot and was not run. */
export const BUSY_WAITED_MESSAGE = `This call waited ${MAX_QUEUE_WAIT_MS / 1000} s for a free slot on this Connection and was not run. Try again in a few seconds, or send fewer calls at once.`;

/** The server did not answer in time to select it: the agent client gives up after its own, shorter limit. */
export const UNREACHABLE_SELECTION_MESSAGE = `L'Atelier could not reach this Connection's server within ${AGENT_OPEN_TIMEOUT_MS / 1000} s. Ask the user to check the Connection in L'Atelier.`;

/** A call stopped because its Connection closed, dropped or stopped being shared while it ran (X27 §17.2). */
export const CONNECTION_STOPPED_MESSAGE = 'The Connection was closed or stopped being shared while this call ran.';

/** The app is quitting: its own wording, not the client's. */
export const APP_STOPPED_MESSAGE = "L'Atelier is closing, so this call was stopped.";

/** The database driver refused to encode what the Agent sent, such as a field name with a null byte. */
export const UNENCODABLE_INPUT_MESSAGE = invalidInputText(
  'input',
  'holds a name or value the database cannot store or query, such as a field name that contains a null byte',
  'Names and values the database can store are accepted',
);

/** A call whose Agent Read Log row could not be written returns no data (X27 §11.2). */
export const RECORD_FAILED_MESSAGE =
  "L'Atelier could not record this call in its Agent Read Log, so it returned no data. Not caused by your query.";

/**
 * NOT_OPEN when the user said no: they dismissed this session's request for
 * the Connection, or declined X29's question. Nothing was asked of them this
 * time, so the Agent is told not to keep trying (X27 §16.6).
 */
export const NOT_OPEN_DECLINED_MESSAGE =
  'The Connection is shared but not open, and the user chose not to open it now. Do not retry unless the user asks you to.';

/**
 * The default NOT_OPEN text with the Connection's link (X32 §7): the user was
 * asked to open it, and the link shows them where. An id that is not one of
 * the app's own gets the text alone.
 */
export function notOpenAskedMessage(connectionId: string): string {
  const link = buildAppLink({ kind: 'connection', connectionId });
  return link === null ? DEFAULT_MESSAGES.NOT_OPEN : `${DEFAULT_MESSAGES.NOT_OPEN} The user can open it from ${link}.`;
}

/** The user accepted the question and the Connection has not finished opening: waiting briefly is the whole remedy. */
export const NOT_OPEN_OPENING_MESSAGE = 'This Connection is still opening. Call the tool again in a few seconds.';

/** The token is gone: revoked or regenerated while Agent Access is on. */
export const ACCESS_OFF_TOKEN_REVOKED_MESSAGE =
  "This Agent's token was revoked. Ask the user to copy the setup again from L'Atelier's Agents page, then reconnect this MCP server.";

/** The Agent Access switch is off. */
export const ACCESS_OFF_SWITCHED_OFF_MESSAGE =
  "Agent Access is turned off in L'Atelier. Ask the user to turn it on, then reconnect this MCP server.";

export function defaultAgentMessage(code: AgentErrorCode): string {
  return DEFAULT_MESSAGES[code];
}

/**
 * An error the app raises on purpose. Its message is app-written and safe to
 * send; nothing that reaches an Agent may be built from a driver's message.
 */
export class AgentToolError extends Error {
  public readonly code: AgentErrorCode;
  public readonly serverCode?: number;

  constructor(code: AgentErrorCode, message?: string, serverCode?: number, options?: ErrorOptions) {
    super(message ?? DEFAULT_MESSAGES[code], options);
    this.name = 'AgentToolError';
    this.code = code;
    this.serverCode = serverCode;
  }
}

/**
 * An INVALID_INPUT the app raises on purpose, worded the one way (X27 §9.4):
 * `<input>: <problem>. <accepted>.` Every guard throws through this, so an
 * Agent reads one shape whichever check refused it.
 */
export function invalidInput(input: string, problem: string, accepted: string, options?: ErrorOptions): AgentToolError {
  return new AgentToolError('INVALID_INPUT', invalidInputText(input, problem, accepted), undefined, options);
}

export interface AgentError {
  code: AgentErrorCode;
  message: string;
  /** The server's numeric error code, only ever on DB_ERROR. */
  serverCode?: number;
  /** The server's code name, only with a `serverCode` and only when it is a plain identifier. */
  codeName?: string;
  /** The operator or stage the server called unknown, only when the Agent itself sent that exact token (X27 §17.2). */
  operator?: Misspelt;
}

function isAbort(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown } | null;
  return e?.name === 'AbortError' || e?.name === 'MongoAbortedError' || e?.code === 'ABORT_ERR';
}

/** The driver could not reach, or could not keep talking to, the server. */
function isUnreachable(err: unknown): boolean {
  return err instanceof MongoServerSelectionError || err instanceof MongoNetworkError || err instanceof MongoTopologyClosedError;
}

/** The text for an unreachable server: a selection timeout says how long the agent client waited. */
export function unreachableMessage(err: unknown): string {
  return err instanceof MongoServerSelectionError ? UNREACHABLE_SELECTION_MESSAGE : DEFAULT_MESSAGES.UNREACHABLE;
}

/** What an error raised with no schema to read describes nothing of its input. */
const NO_INPUT: ZodDescribeContext = { input: undefined, allowedKeys: [] };

/**
 * Maps anything thrown on the read path to a code and an app-written message.
 * The driver's own message is forwarded nowhere: it can echo field values,
 * namespaces and hosts. A driver error keeps only its numeric code and a code
 * name that is a plain identifier; the hint is the app's, keyed by the number.
 * The one thing read from the message is whether it names an unknown operator
 * or stage that the Agent itself sent (`agentInput`), and then only that token.
 * An error that is neither the app's nor the driver's is a defect in L'Atelier.
 */
export function toAgentError(err: unknown, zod: ZodDescribeContext = NO_INPUT, agentInput?: unknown): AgentError {
  if (err instanceof AgentToolError) {
    return { code: err.code, message: err.message, serverCode: err.serverCode };
  }
  if (err instanceof ZodError) {
    return { code: 'INVALID_INPUT', message: describeZodIssues(err, zod) };
  }
  // The driver's encoder refused the Agent's own input, before anything reached the server.
  if (BSON.BSONError.isBSONError(err)) return { code: 'INVALID_INPUT', message: UNENCODABLE_INPUT_MESSAGE };
  if (isAbort(err)) return { code: 'CANCELLED', message: DEFAULT_MESSAGES.CANCELLED };
  if (isMaxTimeMSExpired(err)) return { code: 'TIMEOUT', message: DEFAULT_MESSAGES.TIMEOUT };
  if (isUnreachable(err)) return { code: 'UNREACHABLE', message: unreachableMessage(err) };
  if (err instanceof MongoError) {
    const serverCode = (err as { code?: unknown }).code;
    if (typeof serverCode === 'number' && Number.isInteger(serverCode)) {
      const operator = misspeltToken(serverCode, String((err as { message?: unknown }).message ?? ''), agentInput);
      return {
        code: 'DB_ERROR',
        message: DEFAULT_MESSAGES.DB_ERROR,
        serverCode,
        codeName: safeCodeName((err as { codeName?: unknown }).codeName),
        ...(operator === null ? {} : { operator }),
      };
    }
    return { code: 'DB_ERROR', message: DEFAULT_MESSAGES.DB_ERROR };
  }
  return { code: 'INTERNAL', message: DEFAULT_MESSAGES.INTERNAL };
}

/** What a stack frame looks like: a function and a place that is a file or a node: module, then line and column. */
const FRAME = /^\s+at (?:.+ \()?(?:file:|node:|\/|[A-Za-z]:\\).*:\d+:\d+\)?$/;
const MAX_FRAME_LINE = 500;

/** The stack with the message part taken off, however many lines the message has. */
function framesPart(err: Error, stack: string): string {
  const header = `${err.name}: ${err.message}`;
  if (stack.startsWith(header)) return stack.slice(header.length);
  return stack.split('\n').slice(String(err.message).split('\n').length).join('\n');
}

/**
 * The stack frames of an error and nothing else. The message is cut off first
 * (a message can hold a line that looks like a frame), and what is left must
 * still look like a frame, so the log never carries a value or a host.
 */
export function stackFrames(err: unknown, max = 8): string[] {
  if (!(err instanceof Error) || typeof err.stack !== 'string') return [];
  return framesPart(err, err.stack)
    .split('\n')
    .filter((line) => line.length <= MAX_FRAME_LINE && FRAME.test(line))
    .slice(0, max)
    .map((line) => line.trim());
}

/**
 * The text of an error result: `<CODE>: <app message>`, plus the server code,
 * its name, the Agent's own misspelt token and the app's hint on DB_ERROR.
 */
export function errorText(error: AgentError): string {
  if (error.serverCode === undefined) return `${error.code}: ${error.message}`;
  const name = error.codeName === undefined ? '' : ` ${error.codeName}`;
  const hint = hintFor(error.serverCode);
  const named = misspeltSentence(error.operator ?? null);
  return `${error.code}: ${error.message} (server code ${error.serverCode}${name})${named === null ? '' : ` ${named}`}${hint === null ? '' : ` Hint: ${hint}`}`;
}
