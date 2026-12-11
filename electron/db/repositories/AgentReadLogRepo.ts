import { randomUUID } from 'node:crypto';
import type { Database, Statement } from 'better-sqlite3';
import type { AgentCallRow, AgentCallsQuery } from '@shared/types';
import { SystemError } from '../../errors.ts';
import type { Logger } from '../../log.ts';
import { AGENT_ERROR_CODES, type AgentOutcome } from '../../agent/errorMap.ts';
import { callsFilter, isTruncatedMarker } from '../../agent/callQuery.ts';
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
  /** The server's numeric code of a `DB_ERROR`; absent or null on every other row. */
  serverCode?: number | null;
  /** The validated code name that came with `serverCode`; absent or null otherwise. */
  codeName?: string | null;
  /** The exact text of the error result the Agent received; absent or null on `ok` and `INPUT_REQUIRED`. Sealed here. */
  errorMessage?: string | null;
}

const OUTCOMES: ReadonlySet<string> = new Set<string>(['ok', 'INPUT_REQUIRED', ...AGENT_ERROR_CODES]);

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
  request_json: Buffer | null;
  doc_count: number;
  bytes: number;
  duration_ms: number;
  outcome: string;
  truncated: number;
  server_code: number | null;
  code_name: string | null;
  error_message: Buffer | null;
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
         server_code, code_name, error_message)
      VALUES
        (@id, @session_id, @ts, @token_id, @token_name, @client_name, @client_version, @connection_id, @connection_name,
         @database, @collection, @tool, @request_json, @doc_count, @bytes, @duration_ms, @outcome, @truncated,
         @server_code, @code_name, @error_message)
    `);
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
    this.insertStmt.run({
      id,
      session_id: entry.sessionId ?? null,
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
      server_code: entry.serverCode ?? null,
      code_name: entry.codeName ?? null,
      error_message: errorMessage,
    });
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
   * opened reads as none.
   */
  listCalls(query: AgentCallsQuery): AgentCallRow[] {
    const { where, params } = callsFilter(query);
    const rows = this.prepared(where).all({ ...params, limit: query.limit }) as LogDbRow[];
    return rows.map((row) => {
      const request =
        row.request_json === null
          ? null
          : openListedCell(this.cipher, this.log, 'agent_read_log', 'request_json', row.id, row.request_json);
      const errorMessage =
        row.error_message === null
          ? null
          : openListedCell(this.cipher, this.log, 'agent_read_log', 'error_message', row.id, row.error_message);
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
        errorMessage,
        request,
        requestTruncated: request !== null && isTruncatedMarker(request, REQUEST_JSON_MAX_BYTES),
      };
    });
  }

  private prepared(where: string): Statement {
    let stmt = this.listStmts.get(where);
    if (!stmt) {
      stmt = this.db.prepare(`SELECT * FROM agent_read_log ${where} ORDER BY ts DESC, id DESC LIMIT @limit`);
      this.listStmts.set(where, stmt);
    }
    return stmt;
  }
}
