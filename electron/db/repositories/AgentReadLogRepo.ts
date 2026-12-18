import { randomUUID } from 'node:crypto';
import type { Database, Statement } from 'better-sqlite3';
import { z } from 'zod';
import type { AgentCallFacets, AgentCallRow, AgentCallsQuery, AgentNoteSubmitSummary, AgentSessionReach } from '@shared/types';
import { SystemError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { AGENT_ERROR_CODES, type AgentOutcome } from '../../agent/errorMap.ts';
import { callsFilter, isTruncatedMarker } from '../../agent/callQuery.ts';
import { FAILED_OUTCOME_SQL, outcomeKind, REFUSED_OUTCOME_SQL } from '../../agent/outcomeClass.ts';
import type { ColumnCipher } from '../columnCipher.ts';
import { openListedCell } from './listedCell.ts';

/** `request_json` is capped here (X27 §11.2): a refused, oversized request is still logged and must not grow the table. */
export const REQUEST_JSON_MAX_BYTES = 16_384;
const REQUEST_HEAD_CHARS = 16_000;

/**
 * The request as stored: unchanged when it fits, else a marker holding its
 * size and the start of it. The marker itself is kept under the cap, so
 * characters the JSON encoder must escape cannot push it back over.
 */
export function capRequestJson(json: string): string {
  const bytes = Buffer.byteLength(json);
  if (bytes <= REQUEST_JSON_MAX_BYTES) return json;
  let head = json.slice(0, REQUEST_HEAD_CHARS);
  for (;;) {
    const marker = JSON.stringify({ truncated: true, bytes, head });
    if (Buffer.byteLength(marker) <= REQUEST_JSON_MAX_BYTES) return marker;
    head = head.slice(0, Math.floor(head.length * 0.9));
  }
}

/** The most Connections and tools `callFacets` answers with (X27 §17.7). */
export const FACET_CONNECTIONS_MAX = 500;
export const FACET_TOOLS_MAX = 64;
export const FACET_AGENTS_MAX = 500;

/** `error_message` is capped here (X27 §17.3): the text of one error result, which is short, so the cap only bounds a bug. */
export const ERROR_MESSAGE_MAX_BYTES = 4_096;

/** The error text as stored: unchanged when it fits, else its first bytes cut at a character boundary. */
export function capErrorMessage(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  if (bytes.length <= ERROR_MESSAGE_MAX_BYTES) return text;
  let end = ERROR_MESSAGE_MAX_BYTES;
  // A UTF-8 continuation byte is 10xxxxxx: the cut fell inside a character, so step back to where it starts.
  while (end > 0 && (bytes[end]! & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString('utf8');
}

type AppliedLimits = AgentCallRow['appliedLimits'];

/** The column's text for the limits a call hit: `limit` first when both, and null for a call that was not cut. */
export function encodeAppliedLimits(limits: AppliedLimits | undefined): string | null {
  if (!limits || limits.length === 0) return null;
  const hitLimit = limits.includes('limit');
  const hitBytes = limits.includes('bytes');
  if (hitLimit && hitBytes) return 'limit,bytes';
  return hitLimit ? 'limit' : 'bytes';
}

function decodeAppliedLimits(cell: string | null): AppliedLimits {
  if (cell === null) return null;
  return cell === 'limit,bytes' ? ['limit', 'bytes'] : [cell as 'limit' | 'bytes'];
}

/** One session's counters moving by one call. */
interface SessionBump {
  sessionId: string;
  ts: string;
  refused: 0 | 1;
  failed: 0 | 1;
}

export interface AgentReadLogEntry {
  /** The session the call came in on; absent or null for a row written outside one. */
  sessionId?: string | null;
  ts: string;
  tokenId: string | null;
  tokenName: string | null;
  clientName: string | null;
  clientVersion: string | null;
  connectionId: string | null;
  connectionName: string | null;
  database: string | null;
  collection: string | null;
  tool: string;
  /** The tool's arguments as the Agent sent them, JSON-encoded. */
  requestJson: string | null;
  docCount: number;
  bytes: number;
  durationMs: number;
  outcome: AgentOutcome;
  truncated: boolean;
  /** The limits that cut the answer, when it was cut; absent or null otherwise. */
  appliedLimits?: AppliedLimits;
  /** The server's numeric code of a `DB_ERROR`; absent or null on every other row. */
  serverCode?: number | null;
  /** The validated code name that came with `serverCode`; absent or null otherwise. */
  codeName?: string | null;
  /** The exact text of the error result the Agent received; absent or null on `ok` and `INPUT_REQUIRED`. Sealed here. */
  errorMessage?: string | null;
  /** What a `submit_notes` call did, as `AgentNoteSubmitSummary` JSON; absent or null on every other row. Sealed here. */
  resultSummary?: string | null;
}

/** The stored summary's shape, checked on read: a cell that opens but does not parse reads as none, with a warning. */
const ResultSummarySchema = z.strictObject({
  items: z.array(z.strictObject({ field: z.string(), status: z.enum(['saved', 'waiting for the user', 'unchanged']) })),
  proposalId: z.string().nullable(),
});

const OUTCOMES: ReadonlySet<string> = new Set<string>(['ok', 'INPUT_REQUIRED', ...AGENT_ERROR_CODES]);

/** Every column but the sealed ones: what a `summary` read selects, so it never even loads them. */
const SUMMARY_COLUMNS =
  'id, session_id, ts, token_id, token_name, client_name, client_version, connection_id, connection_name, database, collection, tool, doc_count, bytes, duration_ms, outcome, truncated, applied_limits, server_code, code_name';

interface LogDbRow {
  id: string;
  session_id: string | null;
  ts: string;
  token_id: string | null;
  token_name: string | null;
  client_name: string | null;
  client_version: string | null;
  connection_id: string | null;
  connection_name: string | null;
  database: string | null;
  collection: string | null;
  tool: string;
  /** Absent from a `summary` read. */
  request_json?: Buffer | null;
  doc_count: number;
  bytes: number;
  duration_ms: number;
  outcome: string;
  truncated: number;
  applied_limits: string | null;
  server_code: number | null;
  code_name: string | null;
  /** Absent from a `summary` read. */
  error_message?: Buffer | null;
  /** Absent from a `summary` read. */
  result_summary?: Buffer | null;
}

/**
 * The Agent Read Log (X27 §11). `request_json` and `error_message` are sealed:
 * the request holds literals from the user's data and the error text can hold
 * field names the Agent typed. Database and collection names follow the
 * Audit Log and stay plaintext.
 */
export class AgentReadLogRepo {
  private db: Database;
  private cipher: ColumnCipher;
  private log: Pick<Logger, 'warn'> | undefined;
  private insertStmt: Statement;
  private bumpSessionStmt: Statement;
  private reachStmt: Statement;
  private facetConnectionsStmt: Statement;
  private facetToolsStmt: Statement;
  private facetAgentsStmt: Statement;
  private writeRow: (params: Record<string, unknown>, bump: SessionBump | null) => void;
  private listStmts = new Map<string, Statement>();
  private deleteOlderThanStmt: Statement<[number]>;
  private countStmt: Statement;

  constructor(db: Database, cipher: ColumnCipher, log?: Pick<Logger, 'warn'>) {
    this.db = db;
    this.cipher = cipher;
    this.log = log;
    this.insertStmt = db.prepare(`
      INSERT INTO agent_read_log
        (id, session_id, ts, token_id, token_name, client_name, client_version, connection_id, connection_name,
         database, collection, tool, request_json, doc_count, bytes, duration_ms, outcome, truncated,
         applied_limits, server_code, code_name, error_message, result_summary)
      VALUES
        (@id, @session_id, @ts, @token_id, @token_name, @client_name, @client_version, @connection_id, @connection_name,
         @database, @collection, @tool, @request_json, @doc_count, @bytes, @duration_ms, @outcome, @truncated,
         @applied_limits, @server_code, @code_name, @error_message, @result_summary)
    `);
    // The session's lifetime counters move with the row (X27 §17.6). `last_call_at` only moves forward,
    // so it stays the newest `ts` whatever order rows arrive in, as the backfill's MAX(ts) is. A session
    // with no row (the tables have no foreign keys) matches nothing, which is not an error.
    this.bumpSessionStmt = db.prepare(`
      UPDATE agent_sessions SET
        call_count = call_count + 1,
        refused_count = refused_count + @refused,
        failed_count = failed_count + @failed,
        last_call_at = CASE WHEN last_call_at IS NULL OR last_call_at < @ts THEN @ts ELSE last_call_at END
      WHERE id = @sessionId`);
    // One transaction around the row and its counters: a counter update that throws takes the row with it. Nested in the runner's transaction this is a savepoint.
    this.writeRow = db.transaction((params: Record<string, unknown>, bump: SessionBump | null) => {
      this.insertStmt.run(params);
      if (bump) this.bumpSessionStmt.run(bump);
    });
    this.reachStmt = db.prepare(`
      SELECT
        l.connection_id AS connection_id,
        (SELECT n.connection_name FROM agent_read_log n
          WHERE n.session_id = l.session_id AND n.connection_id = l.connection_id
          ORDER BY n.ts DESC, n.id DESC LIMIT 1) AS connection_name,
        SUM(CASE WHEN l.outcome <> 'INPUT_REQUIRED' THEN 1 ELSE 0 END) AS calls,
        SUM(CASE WHEN l.${REFUSED_OUTCOME_SQL} THEN 1 ELSE 0 END) AS refused,
        SUM(CASE WHEN l.${FAILED_OUTCOME_SQL} THEN 1 ELSE 0 END) AS failed,
        -- Not the asking rounds, as calls and the session's last_call_at are. A Connection only ever asked for has no call, so its newest row of any kind stands in.
        COALESCE(MAX(CASE WHEN l.outcome <> 'INPUT_REQUIRED' THEN l.ts END), MAX(l.ts)) AS last_at,
        (SELECT p.outcome FROM agent_read_log p
          WHERE p.session_id = l.session_id AND p.connection_id = l.connection_id
            AND (p.${REFUSED_OUTCOME_SQL} OR p.${FAILED_OUTCOME_SQL})
          ORDER BY p.ts DESC, p.id DESC LIMIT 1) AS last_problem
      FROM agent_read_log l
      WHERE l.session_id = @sessionId AND l.connection_id IS NOT NULL
      GROUP BY l.connection_id
      ORDER BY last_at DESC, l.connection_id DESC`);
    // Each Connection once, with the name on its newest row, so one deleted since still reads by its last name.
    // The newest ones stand when the log holds more than the cap.
    this.facetConnectionsStmt = db.prepare(`
      SELECT
        l.connection_id AS id,
        (SELECT n.connection_name FROM agent_read_log n
          WHERE n.connection_id = l.connection_id
          ORDER BY n.ts DESC, n.id DESC LIMIT 1) AS name
      FROM agent_read_log l
      WHERE l.connection_id IS NOT NULL
      GROUP BY l.connection_id
      ORDER BY MAX(l.ts) DESC, l.connection_id DESC
      LIMIT ${FACET_CONNECTIONS_MAX}`);
    // Each Agent once, newest first, with the name on its newest row; revoked when its token is gone.
    this.facetAgentsStmt = db.prepare(`
      SELECT
        l.token_id AS id,
        (SELECT n.token_name FROM agent_read_log n
          WHERE n.token_id = l.token_id
          ORDER BY n.ts DESC, n.id DESC LIMIT 1) AS name,
        (l.token_id NOT IN (SELECT t.id FROM agent_tokens t)) AS revoked
      FROM agent_read_log l
      WHERE l.token_id IS NOT NULL
      GROUP BY l.token_id
      ORDER BY MAX(l.ts) DESC, l.token_id DESC
      LIMIT ${FACET_AGENTS_MAX}`);
    this.facetToolsStmt = db.prepare(`SELECT DISTINCT tool FROM agent_read_log ORDER BY tool LIMIT ${FACET_TOOLS_MAX}`);
    // julianday rather than a text comparison: `ts` is ISO-8601 with a `T`
    // separator, `datetime('now', ...)` is not (see AuditRepo).
    this.deleteOlderThanStmt = db.prepare(
      "DELETE FROM agent_read_log WHERE julianday(ts) < julianday('now', '-' || ? || ' days')",
    );
    this.countStmt = db.prepare('SELECT COUNT(*) AS n FROM agent_read_log');
  }

  /**
   * Runs `fn` in one SQLite transaction on the log's database: a tool's own
   * app-state write and its row land together, or neither does.
   */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /** Writes one row and returns its id. Throws when the row cannot be written: the caller must then return no data. */
  insert(entry: AgentReadLogEntry): string {
    if (!OUTCOMES.has(entry.outcome)) {
      throw new SystemError('INTERNAL', 'Unknown Agent Read Log outcome.', { outcome: entry.outcome });
    }
    const id = randomUUID();
    const request =
      entry.requestJson === null
        ? null
        : this.cipher.seal('agent_read_log', 'request_json', id, capRequestJson(entry.requestJson));
    const errorMessage =
      entry.errorMessage == null
        ? null
        : this.cipher.seal('agent_read_log', 'error_message', id, capErrorMessage(entry.errorMessage));
    // Bounded by the call: at most 50 items of a field path each, so no cap of its own.
    const resultSummary =
      entry.resultSummary == null ? null : this.cipher.seal('agent_read_log', 'result_summary', id, entry.resultSummary);
    const kind = outcomeKind(entry.outcome);
    const sessionId = entry.sessionId ?? null;
    // A paused call's asking round is not a call, and a row outside a session counts for no session.
    const bump: SessionBump | null =
      sessionId === null || kind === 'asked'
        ? null
        : { sessionId, ts: entry.ts, refused: kind === 'refused' ? 1 : 0, failed: kind === 'failed' ? 1 : 0 };
    const params = {
      id,
      session_id: sessionId,
      ts: entry.ts,
      token_id: entry.tokenId,
      token_name: entry.tokenName,
      client_name: entry.clientName,
      client_version: entry.clientVersion,
      connection_id: entry.connectionId,
      connection_name: entry.connectionName,
      database: entry.database,
      collection: entry.collection,
      tool: entry.tool,
      request_json: request,
      doc_count: entry.docCount,
      bytes: entry.bytes,
      duration_ms: entry.durationMs,
      outcome: entry.outcome,
      truncated: entry.truncated ? 1 : 0,
      applied_limits: encodeAppliedLimits(entry.appliedLimits),
      server_code: entry.serverCode ?? null,
      code_name: entry.codeName ?? null,
      error_message: errorMessage,
      result_summary: resultSummary,
    };
    this.writeRow(params, bump);
    return id;
  }

  /** Delete rows older than `days` days. Returns the rows affected. */
  deleteOlderThan(days: number): number {
    return this.deleteOlderThanStmt.run(days).changes;
  }

  count(): number {
    return (this.countStmt.get() as { n: number }).n;
  }

  /**
   * Newest first on `(ts, id)`, keyset-paged (X27 §16.5). The request and the
   * error text are opened here, for this answer only; one that cannot be
   * opened reads as none. With `fields: 'summary'` neither is read or opened,
   * and both come back null (X27 §17.7).
   */
  listCalls(query: AgentCallsQuery): AgentCallRow[] {
    const { where, params } = callsFilter(query);
    const summary = query.fields === 'summary';
    const rows = this.prepared(where, summary).all({ ...params, limit: query.limit }) as LogDbRow[];
    return rows.map((row) => {
      const request =
        summary || row.request_json == null
          ? null
          : openListedCell(this.cipher, this.log, 'agent_read_log', 'request_json', row.id, row.request_json);
      const errorMessage =
        summary || row.error_message == null
          ? null
          : openListedCell(this.cipher, this.log, 'agent_read_log', 'error_message', row.id, row.error_message);
      const resultSummary = summary || row.result_summary == null ? null : this.resultSummaryOf(row.id, row.result_summary);
      return {
        id: row.id,
        sessionId: row.session_id,
        ts: row.ts,
        tokenId: row.token_id,
        tokenName: row.token_name,
        clientName: row.client_name,
        clientVersion: row.client_version,
        connectionId: row.connection_id,
        connectionName: row.connection_name,
        database: row.database,
        collection: row.collection,
        tool: row.tool,
        docCount: row.doc_count,
        bytes: row.bytes,
        durationMs: row.duration_ms,
        outcome: row.outcome,
        serverCode: row.server_code,
        codeName: row.code_name,
        truncated: row.truncated === 1,
        appliedLimits: decodeAppliedLimits(row.applied_limits),
        errorMessage,
        request,
        requestTruncated: request !== null && isTruncatedMarker(request, REQUEST_JSON_MAX_BYTES),
        resultSummary,
      };
    });
  }

  /** A row's call summary, opened and parsed; one that cannot be opened or does not have the stored shape reads as none. */
  private resultSummaryOf(id: string, cell: Buffer): AgentNoteSubmitSummary | null {
    const text = openListedCell(this.cipher, this.log, 'agent_read_log', 'result_summary', id, cell);
    if (text === null) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
      this.log?.warn('db', 'skipped an unreadable call summary', { id });
      return null;
    }
    const parsed = ResultSummarySchema.safeParse(raw);
    if (!parsed.success) {
      this.log?.warn('db', 'skipped an unreadable call summary', { id });
      return null;
    }
    return parsed.data;
  }

  /**
   * One entry per Connection the session named, newest first: how many calls,
   * refusals and failures, the newest call's time, the Connection's name from
   * its newest row, and the outcome of its newest refused or failed row.
   * Rows with no Connection are left out. One grouped query on the session's index.
   */
  sessionReach(sessionId: string): AgentSessionReach[] {
    const rows = this.reachStmt.all({ sessionId }) as Array<{
      connection_id: string;
      connection_name: string | null;
      calls: number;
      refused: number;
      failed: number;
      last_at: string;
      last_problem: string | null;
    }>;
    return rows.map((r) => ({
      connectionId: r.connection_id,
      connectionName: r.connection_name,
      calls: r.calls,
      refused: r.refused,
      failed: r.failed,
      lastAt: r.last_at,
      lastProblem: r.last_problem,
    }));
  }

  /** Every Connection, tool and Agent the log holds (X27 §17.7): the options of All activity's filters. */
  callFacets(): AgentCallFacets {
    const connections = this.facetConnectionsStmt.all() as Array<{ id: string; name: string | null }>;
    const tools = this.facetToolsStmt.all() as Array<{ tool: string }>;
    const agents = this.facetAgentsStmt.all() as Array<{ id: string; name: string | null; revoked: number }>;
    return {
      connections: connections.map((c) => ({ id: c.id, name: c.name })),
      tools: tools.map((t) => t.tool),
      agents: agents.map((a) => ({ id: a.id, name: a.name, revoked: a.revoked === 1 })),
    };
  }

  private prepared(where: string, summary: boolean): Statement {
    const key = `${summary ? 'summary' : 'full'}\u0000${where}`;
    let stmt = this.listStmts.get(key);
    if (!stmt) {
      stmt = this.db.prepare(`SELECT ${summary ? SUMMARY_COLUMNS : '*'} FROM agent_read_log ${where} ORDER BY ts DESC, id DESC LIMIT @limit`);
      this.listStmts.set(key, stmt);
    }
    return stmt;
  }
}
