import type { AgentCallSummary } from '@shared/types';
import type { AgentGate, AgentSessionIdentity } from './AgentGate.ts';
import type { AgentReadLogEntry } from '../db/repositories/AgentReadLogRepo.ts';
import type { Logger } from '../log.ts';
import { z } from 'zod';
import {
  ACCESS_OFF_SWITCHED_OFF_MESSAGE,
  ACCESS_OFF_TOKEN_REVOKED_MESSAGE,
  AgentToolError,
  APP_STOPPED_MESSAGE,
  errorText,
  invalidInput,
  NOT_OPEN_DECLINED_MESSAGE,
  NOT_OPEN_OPENING_MESSAGE,
  defaultAgentMessage,
  notOpenAskedMessage,
  RECORD_FAILED_MESSAGE,
  stackFrames,
  toAgentError,
  type AgentError,
  type AgentOutcome,
} from './errorMap.ts';
import { layoutResult, metaLine } from './envelope.ts';
import { openConnectionMessage, type OpenConnectionAnswer } from './openConnectionPause.ts';
import { buildAppLink } from '../links/appLink.ts';
import type { ZodDescribeContext } from './zodDescribe.ts';
import type { AgentNoteProposals, AgentNotes, AgentProposals, AgentQueryRequests, AgentReferenceRules, AgentTool, ToolOutcome } from './tools.ts';

export interface AgentCallResult {
  [key: string]: unknown;
  content: Array<{ type: 'text'; text: string }>;
  isError?: boolean;
}

export interface AgentToolRunnerDeps {
  gate: AgentGate;
  tools: readonly AgentTool[];
  /** `transaction` holds a tool's own write and its row together. */
  readLog: { insert(entry: AgentReadLogEntry): string; transaction<T>(fn: () => T): T };
  tokens: { touchLastUsed(id: string, at: string): void };
  connections: { findById(id: string): { id: string; name: string } | null };
  log: Pick<Logger, 'warn' | 'error'> & Partial<Pick<Logger, 'debug'>>;
  /** The Reference Rules the relation tools read (X27 §16.7). */
  refs: AgentReferenceRules;
  /** The Notes the Catalog tools read (X31 §5). */
  notes: AgentNotes;
  /** The Proposals the X28 tools file and read. */
  proposals: AgentProposals;
  /** The Note Proposals `submit_notes` files and `get_proposal` reads (X31 §5.4). */
  noteProposals: AgentNoteProposals;
  /** The Query requests `show_query` files (X28 §4.4). */
  queryRequests: AgentQueryRequests;
  /** Follows a `latelier://` link for the card's button (X32 §7.1). */
  openLink: (link: string) => void;
  /**
   * Called once per Agent Read Log row written, with the row as stored minus
   * its request: for the read counts and the live call feed. `call` holds what
   * main needs of the call that is not stored on the row, kept out of the row
   * so it never reaches the renderer.
   */
  onRowWritten?: (row: AgentCallSummary, call: { answered: boolean }) => void;
  /** Whether the user dismissed this session's Connection request for the Connection (X27 §16.6). */
  openDeclined?: (sessionId: string, connectionId: string) => boolean;
  /** Records that the user declined or cancelled the question for this pair, so later calls do not ask again this session. */
  markOpenDeclined?: (sessionId: string, connectionId: string) => void;
  /** Whether Agent Access is on: tells a revoked token from the switch being off. */
  accessOn?: () => boolean;
  now?: () => number;
}

/** What the client of this call can show the user: a question about a closed Connection (X29 §4), with its answer, and the card (X32 §7.1). */
export interface AgentAskState {
  /** A 2026-07-28 request from a client that declares form elicitation. */
  canAsk: boolean;
  /** A 2026-07-28 request from a client that declares URL-mode elicitation; absent means it does not. */
  canAskUrl?: boolean;
  answer: OpenConnectionAnswer;
  /** The client draws the card, so the card's own tool is there for it; absent means it does not. */
  cards?: boolean;
}

const NEVER_ASK: AgentAskState = { canAsk: false, answer: 'none' };

/**
 * A call either ends with a result or pauses with the one question X29 asks:
 * as a URL-mode elicitation when `url` is set (the Connection's app link,
 * X32 §8), otherwise as a form.
 */
export type AgentCallReply =
  | { kind: 'result'; result: AgentCallResult; closeSession: boolean }
  | { kind: 'ask'; message: string; url: string | null };

/** A cut for any string lifted from the Agent's arguments into a log column. */
const MAX_LOGGED_NAME = 256;
const MAX_LOGGED_TOOL = 64;

function stringField(args: unknown, key: string): string | null {
  if (typeof args !== 'object' || args === null) return null;
  const value = (args as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.slice(0, MAX_LOGGED_NAME) : null;
}

/** The field names a tool takes, for an unknown-field answer: every tool's schema is an object. */
function inputKeys(schema: z.ZodType): string[] {
  return schema instanceof z.ZodObject ? Object.keys(schema.shape) : [];
}

/** Every tool but `list_connections` names a Connection; only those can be refused NOT_OPEN. */
function takesConnection(input: unknown): input is { connectionId: string } {
  return typeof input === 'object' && input !== null && typeof (input as { connectionId?: unknown }).connectionId === 'string';
}

/**
 * The arguments as the row stores them. Input nested thousands deep parses
 * (the transport's own parser has no depth limit) but `JSON.stringify` throws
 * on it: that must not cost the call its row, or a refusal would turn into
 * INTERNAL and leave no trace. The marker is stored like any other request.
 */
export function requestJsonOf(rawArgs: unknown): string {
  try {
    return JSON.stringify(rawArgs ?? {});
  } catch (err) {
    if (err instanceof RangeError) return '{"unserializable":true}';
    throw err;
  }
}

/**
 * Runs one `tools/call` in the order X27 requires: re-check the token, parse
 * the input, run the tool, then write the Agent Read Log row before any data
 * is returned. Every outcome, refusals included, writes its row; a row that
 * cannot be written turns the call into INTERNAL with no data.
 */
export class AgentToolRunner {
  private deps: AgentToolRunnerDeps;
  private byName: Map<string, AgentTool>;

  constructor(deps: AgentToolRunnerDeps) {
    this.deps = deps;
    this.byName = new Map(deps.tools.map((t) => [t.name, t]));
  }

  async call(
    session: AgentSessionIdentity,
    name: string,
    rawArgs: unknown,
    signal: AbortSignal,
    ask: AgentAskState = NEVER_ASK,
  ): Promise<AgentCallReply> {
    const now = this.deps.now ?? Date.now;
    const t0 = now();
    let outcome: ToolOutcome | null = null;
    let failure: AgentError | null = null;
    let closeSession = false;
    let zodContext: ZodDescribeContext | undefined;

    try {
      if (this.deps.gate.checkToken(session) !== 'ok') {
        // The token was revoked or regenerated, or Agent Access went off: the
        // session ends once this answer has been sent.
        closeSession = true;
        // Only when the runner can tell which: any other reason keeps the generic text.
        const switchedOff = this.deps.accessOn === undefined ? null : !this.deps.accessOn();
        throw new AgentToolError(
          'ACCESS_OFF',
          switchedOff === null ? undefined : switchedOff ? ACCESS_OFF_SWITCHED_OFF_MESSAGE : ACCESS_OFF_TOKEN_REVOKED_MESSAGE,
        );
      }
      this.deps.tokens.touchLastUsed(session.tokenId, new Date(now()).toISOString());
      const tool = this.byName.get(name);
      if (!tool || (tool.cardOnly && !ask.cards)) {
        // The card's tool is never offered by name: it is not for an Agent to pick.
        const names = this.deps.tools.filter((t) => !t.cardOnly).map((t) => t.name);
        throw invalidInput('name', 'no tool has this name', `The tools are: ${names.join(', ')}`);
      }
      zodContext = { input: rawArgs ?? {}, allowedKeys: inputKeys(tool.inputSchema) };
      const input = tool.inputSchema.parse(rawArgs ?? {});
      // Declined, cancelled or garbled: the user did not open it, so the gate is not run again.
      if (ask.answer === 'refused' && takesConnection(input)) {
        // The user said no in the Agent's host: remember it, so the next call does not ask again.
        this.deps.markOpenDeclined?.(session.sessionId, input.connectionId);
        throw new AgentToolError('NOT_OPEN', NOT_OPEN_DECLINED_MESSAGE);
      }
      const ran = tool.run(input, {
        gate: this.deps.gate,
        session,
        signal,
        log: this.deps.log,
        refs: this.deps.refs,
        notes: this.deps.notes,
        proposals: this.deps.proposals,
        noteProposals: this.deps.noteProposals,
        queryRequests: this.deps.queryRequests,
        openLink: this.deps.openLink,
      });
      // A synchronous tool is not awaited: from its checks to its row nothing else runs, so a write it plans cannot be raced.
      outcome = ran instanceof Promise ? await ran : ran;
    } catch (err) {
      failure = toAgentError(err, zodContext, rawArgs);
      if (failure.code === 'DB_ERROR' || failure.code === 'UNREACHABLE' || failure.code === 'INTERNAL') {
        // Only the error's class and numeric code: a driver message can quote document values.
        // An internal error also logs where it came from, as frames alone: the lines before them hold its message.
        // The gate wraps what it could not open in an AgentToolError: what to log is the error inside it.
        const source = err instanceof AgentToolError && err.cause !== undefined ? err.cause : err;
        const causeCode = (source as { code?: unknown } | null)?.code;
        this.deps.log.warn('agent', 'tool failed', {
          tool: name.slice(0, MAX_LOGGED_TOOL),
          errName: source instanceof Error ? source.name : typeof source,
          serverCode: failure.serverCode,
          ...(source !== err && typeof causeCode === 'number' && Number.isInteger(causeCode) ? { causeCode } : {}),
          ...(failure.code === 'INTERNAL' ? { frames: stackFrames(source) } : {}),
        });
      }
    }

    const durationMs = Math.max(0, Math.round(now() - t0));
    const target = this.target(rawArgs);
    const declined =
      failure?.code === 'NOT_OPEN' && target.connectionId !== null && this.deps.openDeclined?.(session.sessionId, target.connectionId) === true;
    const question = failure?.code === 'NOT_OPEN' ? this.question(ask, target.connectionId, target.connectionName, declined) : null;
    if (failure?.code === 'NOT_OPEN' && question === null) {
      if (ask.answer === 'accept' && target.connectionId !== null && this.deps.gate.isOpening(target.connectionId)) {
        // The user did open it: the pool has not finished, so "asked the user" would be wrong.
        failure = { ...failure, message: NOT_OPEN_OPENING_MESSAGE };
      } else if (declined) {
        // A refusal on a pair the user dismissed must not claim the user was asked again.
        failure = { ...failure, message: NOT_OPEN_DECLINED_MESSAGE };
      } else if (target.connectionId !== null && failure.message === defaultAgentMessage('NOT_OPEN')) {
        // The user was asked to open it: the Connection's link shows them where (X32 §7).
        failure = { ...failure, message: notOpenAskedMessage(target.connectionId) };
      }
    }
    const text = failure ? errorText(failure) : outcome!.text;
    let rowOutcome: AgentOutcome = 'ok';
    if (question !== null) rowOutcome = 'INPUT_REQUIRED';
    else if (failure) rowOutcome = failure.code;
    // Error detail is stored on the row an Agent got an error for: not on `ok`, and not on the asking round, whose refusal text never reached the Agent.
    const detail = failure && question === null ? failure : null;
    const summary: Omit<AgentCallSummary, 'id'> = {
      sessionId: session.sessionId,
      ts: new Date(t0).toISOString(),
      tokenId: session.tokenId,
      tokenName: session.tokenName,
      clientName: session.clientName,
      clientVersion: session.clientVersion,
      ...target,
      tool: name.slice(0, MAX_LOGGED_TOOL),
      docCount: failure ? 0 : outcome!.count,
      // The asking round returns no data: nothing of the refusal text it replaces reaches the Agent.
      bytes: question === null ? Buffer.byteLength(text) : 0,
      durationMs,
      outcome: rowOutcome,
      // Only a database error has a server code (X27 §17.3), whatever else an error carries.
      serverCode: detail?.code === 'DB_ERROR' ? (detail.serverCode ?? null) : null,
      codeName: detail?.code === 'DB_ERROR' ? (detail.codeName ?? null) : null,
      truncated: failure ? false : outcome!.truncated === true,
      // A tool that did not say which limit it hit leaves the reason unknown, which reads as none.
      appliedLimits: failure || !outcome!.appliedLimits?.length ? null : outcome!.appliedLimits,
    };
    let rowId: string;
    const commit = failure ? undefined : outcome!.commit;
    const write = (): string => {
      commit?.();
      // The message goes on the row alone: `summary` is what the live feed pushes, and it never carries the text.
      return this.deps.readLog.insert({
        ...summary,
        outcome: rowOutcome,
        requestJson: requestJsonOf(rawArgs),
        errorMessage: detail ? text : null,
        // What a writing call did, on its row only: the live feed's summary never carries it.
        resultSummary: failure ? null : (outcome!.resultSummary ?? null),
      });
    };
    try {
      rowId = commit !== undefined ? this.deps.readLog.transaction(write) : write();
    } catch (err) {
      // Fail closed: a read the user cannot see afterwards does not happen.
      this.deps.log.error('agent', 'could not write the Agent Read Log row', {
        errName: err instanceof Error ? err.name : typeof err,
      });
      const refused = toAgentError(new AgentToolError('INTERNAL', RECORD_FAILED_MESSAGE));
      const refusedText = errorText(refused);
      // A write that rolled back still happened as a call: it is recorded on its own, as what the Agent got.
      if (commit !== undefined) this.recordRolledBack(summary, rawArgs, refusedText, ask.answer !== 'none');
      return { kind: 'result', result: { isError: true, content: [{ type: 'text', text: refusedText }] }, closeSession };
    }
    // `answered`: this is a paused call's retry, carrying the user's answer, not a call of its own.
    this.deps.onRowWritten?.({ id: rowId, ...summary }, { answered: ask.answer !== 'none' });
    if (!failure) this.announce(outcome!);

    if (question !== null) return { kind: 'ask', ...question };
    if (failure) {
      return { kind: 'result', result: { isError: true, content: [{ type: 'text', text }] }, closeSession };
    }
    // No `structuredContent` and no `outputSchema`: a client that has one shows the model only that and drops the text holding the data.
    const meta = metaLine({
      count: outcome!.returned ?? outcome!.count,
      truncated: outcome!.truncated === true,
      appliedLimits: outcome!.appliedLimits ?? [],
      durationMs,
      estimate: outcome!.estimate,
    });
    return { kind: 'result', result: { content: [{ type: 'text', text: layoutResult(meta, text) }] }, closeSession };
  }

  /**
   * A call the app stopped before it started, because the app is closing: the
   * Agent gets CANCELLED and the call still has its row (X27 §11.1, one row per
   * call, refusals included). No tool runs and no token is touched. A row that
   * cannot be written is logged and the Agent still gets the same answer, since
   * nothing was read for it.
   */
  refuseAppStopped(session: AgentSessionIdentity, name: string, rawArgs: unknown): AgentCallResult {
    const now = this.deps.now ?? Date.now;
    const failure = toAgentError(new AgentToolError('CANCELLED', APP_STOPPED_MESSAGE));
    const text = errorText(failure);
    const summary: Omit<AgentCallSummary, 'id'> = {
      sessionId: session.sessionId,
      ts: new Date(now()).toISOString(),
      tokenId: session.tokenId,
      tokenName: session.tokenName,
      clientName: session.clientName,
      clientVersion: session.clientVersion,
      ...this.target(rawArgs),
      tool: name.slice(0, MAX_LOGGED_TOOL),
      docCount: 0,
      bytes: Buffer.byteLength(text),
      durationMs: 0,
      outcome: 'CANCELLED',
      serverCode: null,
      codeName: null,
      truncated: false,
      appliedLimits: null,
    };
    let id: string | null = null;
    try {
      id = this.deps.readLog.insert({
        ...summary,
        outcome: failure.code,
        requestJson: requestJsonOf(rawArgs),
        errorMessage: text,
        resultSummary: null,
      });
    } catch (err) {
      this.deps.log.error('agent', 'could not record a call refused at quit', { errName: err instanceof Error ? err.name : typeof err });
    }
    if (id !== null) this.deps.onRowWritten?.({ id, ...summary }, { answered: false });
    return { isError: true, content: [{ type: 'text', text }] };
  }

  /**
   * The row for a writing call whose transaction rolled back: outcome
   * INTERNAL, nothing counted, no result summary, in an insert of its own.
   * When the log itself is what failed this fails too, and the call stays
   * refused with nothing recorded, as any call whose row cannot be written.
   */
  private recordRolledBack(summary: Omit<AgentCallSummary, 'id'>, rawArgs: unknown, text: string, answered: boolean): void {
    const row: Omit<AgentCallSummary, 'id'> = {
      ...summary,
      outcome: 'INTERNAL',
      docCount: 0,
      bytes: Buffer.byteLength(text),
      truncated: false,
      appliedLimits: null,
      serverCode: null,
      codeName: null,
    };
    let id: string;
    try {
      id = this.deps.readLog.insert({ ...row, outcome: 'INTERNAL', requestJson: requestJsonOf(rawArgs), errorMessage: text, resultSummary: null });
    } catch (err) {
      this.deps.log.error('agent', 'could not record a rolled-back call either', { errName: err instanceof Error ? err.name : typeof err });
      return;
    }
    this.deps.onRowWritten?.({ id, ...row }, { answered });
  }

  /** What a committed write announces. It cannot undo the write, so a failure is logged and the call still answers. */
  private announce(outcome: ToolOutcome): void {
    try {
      outcome.afterCommit?.();
    } catch (err) {
      this.deps.log.warn('agent', 'could not announce a tool write', { errName: err instanceof Error ? err.name : typeof err });
    }
  }

  /**
   * The question for a call the gate refused with NOT_OPEN, or null when this
   * call may not ask: the client can show neither a form nor the Connection's
   * link, or it already answered. A client that takes a URL gets the link,
   * which the user follows to see the Connection (X32 §8).
   * A Connection whose name cannot be read is not asked about: the gate passed
   * it as shared, so a missing row means it went away in between. One the user
   * dismissed is not asked about either: they already said no.
   */
  private question(
    ask: AgentAskState,
    connectionId: string | null,
    connectionName: string | null,
    declined: boolean,
  ): { message: string; url: string | null } | null {
    if (ask.answer !== 'none' || connectionId === null || connectionName === null || declined) return null;
    const url = ask.canAskUrl === true ? buildAppLink({ kind: 'connection', connectionId }) : null;
    if (url === null && !ask.canAsk) return null;
    return { message: openConnectionMessage(connectionName, url !== null), url };
  }

  /** The Connection, database and collection an Agent named, whether or not the call was allowed. */
  private target(rawArgs: unknown): Pick<
    AgentReadLogEntry,
    'connectionId' | 'connectionName' | 'database' | 'collection'
  > {
    const connectionId = stringField(rawArgs, 'connectionId');
    const found = connectionId === null ? null : this.deps.connections.findById(connectionId);
    return {
      connectionId,
      connectionName: found?.name ?? null,
      // A Proposal names its source namespace, which is the one its row and any Connection request show.
      database: stringField(rawArgs, 'database') ?? stringField(rawArgs, 'sourceDb'),
      collection: stringField(rawArgs, 'collection') ?? stringField(rawArgs, 'sourceCollection'),
    };
  }
}
