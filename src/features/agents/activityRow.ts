import type {
  AgentCallRow,
  AgentCallSummary,
  AgentCallsQuery,
  AgentFailedCode,
  AgentQueryRequestSeed,
  AgentRefusedCode,
  AgentSessionEndReason,
  AgentSessionReach,
  Stage,
} from '@shared/types';
import { ejsonParse, ejsonStringifyReadable, isPlainDocument } from '../../utils/ejson';
import { prettyPrintJsonKeepingBigInts } from '../../utils/bigIntJson';
import { isWriteStage } from '../../pages/Workspace/Aggregation/pipeline';
import type { LegacySavedFindPayload } from '../../pages/Workspace/legacyBuilder';
import { themeVars } from '../../theme/themeVars';
import { sinceFor, type SinceWindow } from './agentsTime';
import { outcomeKind, type OutcomeKind } from './outcomeClass';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/**
 * One Agent Read Log row as Activity and History show it (X30 §5.2, §9).
 * Everything in a row that came from an Agent or the data (names, the request)
 * is untrusted text.
 */

/** Each outcome code in words, for a refusal or a failure alike. A code a later version adds is shown as it is. */
const OUTCOME_WORDS: Readonly<Record<AgentRefusedCode | AgentFailedCode, string>> = {
  NOT_SHARED: 'not shared',
  NOT_OPEN: 'not open',
  ACCESS_OFF: 'Agent Access off',
  NAMESPACE_DENIED: 'database or collection not allowed',
  STAGE_NOT_ALLOWED: 'stage not allowed',
  JS_NOT_ALLOWED: 'server-side JavaScript',
  INVALID_INPUT: 'invalid input',
  PROPOSAL_DECLINED: 'pair declined',
  ALREADY_CONFIGURED: 'already configured',
  PROPOSAL_LIMIT: 'too many open Proposals',
  NOTE_HAS_VALUE: 'Note holds a value',
  QUERY_DECLINED: 'query declined',
  QUERY_LIMIT: 'too many queries waiting',
  BUSY: 'busy',
  TIMEOUT: 'timed out',
  CANCELLED: 'cancelled',
  UNREACHABLE: 'server unreachable',
  INTERNAL: 'internal error',
  DB_ERROR: 'database error',
};

/** A code in words: `NOT_OPEN` → "not open". */
export function outcomeWords(outcome: string): string {
  return Object.hasOwn(OUTCOME_WORDS, outcome) ? OUTCOME_WORDS[outcome as keyof typeof OUTCOME_WORDS] : outcome;
}

/** X27 §17.5's kind of a row: `ok`, `asked` (a paused call's asking round), `refused` or `failed`. */
export function rowKind(row: Pick<AgentCallSummary, 'outcome'>): OutcomeKind {
  return outcomeKind(row.outcome);
}

/** The row background and result colour of a refusal (warning) or a failure (error); null for any other kind. */
export function outcomeTint(kind: OutcomeKind): { background: string; color: string } | null {
  if (kind === 'refused') return { background: themeVars.warnSoft, color: themeVars.warnText };
  if (kind === 'failed') return { background: themeVars.redSoft, color: themeVars.redText };
  return null;
}

/**
 * A Connection the log names only by id: "(deleted Connection 1a2b3c4d)". The
 * short id tells two such Connections apart, in a row and in the filter.
 */
export function deletedConnectionText(connectionId: string): string {
  return `(deleted Connection ${shortId(connectionId)})`;
}

/**
 * The target column (X30 §19.6, a row's Connection with no name read as {@link deletedConnectionText}): the Connection, then `db.collection`, as
 * "Shop › shop.orders". A call that names no database or collection reads as
 * the Connection alone, and one with neither as nothing.
 */
export function targetText(row: Pick<AgentCallSummary, 'database' | 'collection' | 'connectionName' | 'connectionId'>): string {
  const connection = row.connectionName ?? (row.connectionId ? deletedConnectionText(row.connectionId) : null);
  const namespace = row.database && row.collection ? `${row.database}.${row.collection}` : (row.database ?? row.collection);
  if (connection && namespace) return `${connection} › ${namespace}`;
  return connection ?? namespace ?? '';
}

/**
 * What a tool's stored count counts, singular and plural; a tool not listed counts "items". The one place the
 * nouns live. `capped: false` marks a count that is not the row cap (documents sampled to build the answer, or
 * a per-Connection cut), so a limit cut quotes no number for it.
 */
const RESULT_NOUNS: Readonly<Record<string, { one: string; many: string; capped?: false }>> = {
  find: { one: 'document', many: 'documents' },
  aggregate: { one: 'document', many: 'documents' },
  distinct: { one: 'value', many: 'values' },
  collection_schema: { one: 'document sampled', many: 'documents sampled', capped: false },
  describe_collection: { one: 'document sampled', many: 'documents sampled', capped: false },
  suggest_references: { one: 'document sampled', many: 'documents sampled', capped: false },
  list_connections: { one: 'Connection', many: 'Connections', capped: false },
  list_databases: { one: 'database', many: 'databases' },
  list_collections: { one: 'collection', many: 'collections' },
  describe_database: { one: 'collection', many: 'collections' },
  search_catalog: { one: 'match', many: 'matches' },
  list_indexes: { one: 'index', many: 'indexes' },
  list_references: { one: 'rule', many: 'rules' },
  propose_reference_rule: { one: 'Proposal', many: 'Proposals' },
};
const ITEM_NOUN = { one: 'item', many: 'items' } as const;

/** Why an answer was cut, in words: "cut at the limit (50)", "cut at the size limit", both, or just "cut" for a row that stored no reason. */
function cutText(row: Pick<AgentCallSummary, 'docCount' | 'tool' | 'appliedLimits'>): string {
  const limits = row.appliedLimits ?? [];
  const parts: string[] = [];
  if (limits.includes('limit')) parts.push(RESULT_NOUNS[row.tool]?.capped === false ? 'the limit' : `the limit (${row.docCount})`);
  if (limits.includes('bytes')) parts.push('the size limit');
  return parts.length === 0 ? 'cut' : `cut at ${parts.join(' and ')}`;
}

/**
 * The result column: `50 documents · 38 ms`, `50 documents · cut at the limit (50)`,
 * `12 documents · cut at the size limit`, `refused · not open`, `failed · timed out`, or
 * `asked you to open Shop` for a paused call's asking round (X29 §5). A `count`
 * is always one count: the number it holds is the answer, not rows read. A
 * `show_query` reads nothing: what it did is file a Query request (X30 §20).
 */
export function resultText(
  row: Pick<AgentCallSummary, 'outcome' | 'docCount' | 'durationMs' | 'truncated' | 'bytes' | 'connectionName' | 'tool' | 'appliedLimits'>,
): string {
  if (row.outcome === 'INPUT_REQUIRED') return `asked you to open ${row.connectionName ?? 'the Connection'}`;
  const kind = outcomeKind(row.outcome);
  if (kind === 'refused' || kind === 'failed') return `${kind} · ${outcomeWords(row.outcome)}`;
  if (row.tool === 'show_query') return `filed a query request · ${row.durationMs} ms`;
  // The card's button (X32 §7.1): it reads nothing either.
  if (row.tool === 'open_in_latelier') return `shown in L'Atelier · ${row.durationMs} ms`;
  const noun = RESULT_NOUNS[row.tool] ?? ITEM_NOUN;
  const counted = row.tool === 'count' ? '1 count' : `${row.docCount} ${row.docCount === 1 ? noun.one : noun.many}`;
  if (row.truncated) return `${counted} · ${cutText(row)}`;
  return `${counted} · ${row.durationMs} ms`;
}

/** What the detail panel shows of an error row's text (X30 §19.2). */
export interface ToldDetail {
  /** The error text the Agent received, "Reading…" while a pushed row's text is not read yet, or "No detail recorded". */
  text: string;
  /** "server code 2 BadValue", or "server code 2" with no name; null when the row has none. */
  serverCode: string | null;
}

/**
 * "What the Agent was told": null for an `ok` row and a paused call's asking
 * round, which carry no error. `row.errorMessage` and `codeName` came from the
 * Agent's side and the database: the caller renders them as text.
 */
export function toldDetail(row: Pick<AgentCallRow, 'outcome' | 'errorMessage' | 'serverCode' | 'codeName'>, pending: boolean): ToldDetail | null {
  const kind = outcomeKind(row.outcome);
  if (kind !== 'refused' && kind !== 'failed') return null;
  const serverCode = row.serverCode === null ? null : `server code ${row.serverCode}${row.codeName === null ? '' : ` ${row.codeName}`}`;
  if (row.errorMessage !== null) return { text: row.errorMessage, serverCode };
  return { text: pending ? 'Reading…' : 'No detail recorded', serverCode };
}

/** The request as sent, indented, numbers kept as written; the stored text itself when it is not JSON. */
export function requestText(row: Pick<AgentCallRow, 'request'>): string | null {
  if (row.request === null) return null;
  try {
    return prettyPrintJsonKeepingBigInts(row.request, 2);
  } catch {
    // A request cut at the size cap is still stored as a JSON marker; anything else is shown raw.
    return row.request;
  }
}

/** Where a query opened from a row runs: the row's own Connection, database and collection. */
export interface QueryTarget {
  connectionId: string;
  database: string;
  collection: string;
}

/**
 * What a find or count opens as: the filter, sort, projection, limit and skip
 * as the Filter Bar holds them.
 */
export interface FindSeed extends QueryTarget {
  kind: 'find';
  queryRaw: string;
  /** Blank when the Agent sent none. */
  sort: string;
  /** Blank when the Agent sent none. */
  projectionRaw: string;
  /** The Agent's `limit` as the Limit field holds it; blank when it sent none, and always for a count. */
  limit: string;
  /** The Agent's `skip` as the Skip field holds it (X27 allows 0 to 10,000); blank when it sent none or 0, and always for a count. */
  skip: string;
}

/** What an aggregate opens as: its stages. */
export interface PipelineSeed extends QueryTarget {
  kind: 'aggregate';
  stages: Stage[];
}

export type QuerySeed = FindSeed | PipelineSeed;

const OPENABLE_TOOLS = new Set(['find', 'count', 'aggregate']);

function readable(value: unknown): string {
  return ejsonStringifyReadable(value);
}

/** A document the Agent sent, as Filter Bar text; `fallback` when it sent none; null when it is not a document. */
function documentText(value: unknown, fallback: string): string | null {
  if (value === undefined) return fallback;
  return isPlainDocument(value) ? readable(value) : null;
}

function pipelineStages(value: unknown): Stage[] | null {
  if (!Array.isArray(value)) return null;
  const stages: Stage[] = [];
  for (const [i, stage] of value.entries()) {
    if (!isPlainDocument(stage)) return null;
    const keys = Object.keys(stage as Record<string, unknown>);
    if (keys.length !== 1) return null;
    const op = keys[0]!;
    // A document can steer an Agent into asking for one: never one click from running.
    if (isWriteStage(op)) return null;
    stages.push({ id: i + 1, op, body: readable((stage as Record<string, unknown>)[op]), enabled: true });
  }
  return stages;
}

/** The number types `ejsonParse` revives a canonical `$numberInt`, `$numberLong` and `$numberDouble` to. */
const BSON_NUMBERS: ReadonlySet<string> = new Set(['Int32', 'Long', 'Double']);

/**
 * An Agent's `limit` (an integer, at most 200) as text for the Limit field;
 * blank for anything else. The request may hold it as a plain number or as a
 * canonical `$numberInt`, which parses to a BSON number object.
 */
function limitText(value: unknown): string {
  const n = bsonInteger(value);
  return Number.isInteger(n) && n >= 1 ? String(n) : '';
}

/** A request's number as a JS number: a plain one, or a canonical BSON one; NaN for anything else. */
function bsonInteger(value: unknown): number {
  const bsonNumber = typeof value === 'object' && value !== null && BSON_NUMBERS.has((value as { _bsontype: string })._bsontype);
  return typeof value === 'number' ? value : bsonNumber ? Number(String(value)) : Number.NaN;
}

/** The most skip X27 lets an Agent send. */
const AGENT_SKIP_MAX = 10_000;

/** An Agent's `skip` (a whole number, 0 to 10,000) as text for the Skip field; blank for 0 and for anything else. */
function skipText(value: unknown): string {
  const n = bsonInteger(value);
  return Number.isInteger(n) && n >= 1 && n <= AGENT_SKIP_MAX ? String(n) : '';
}

/**
 * What a tab is filled with from an Agent's own arguments, as JSON text: a
 * find's or count's filter, sort, projection, limit and skip, or an
 * aggregate's stages. Null when the text does not parse into that shape, or a
 * stage writes. One parser for Open as query and for a Query request (X30 §20).
 */
function seedFromRequest(tool: 'find' | 'count' | 'aggregate', target: QueryTarget, requestJson: string): QuerySeed | null {
  let request: unknown;
  try {
    request = ejsonParse(requestJson);
  } catch {
    return null;
  }
  if (!isPlainDocument(request)) return null;
  const args = request as Record<string, unknown>;
  if (tool === 'aggregate') {
    const stages = pipelineStages(Object.hasOwn(args, 'pipeline') ? args.pipeline : undefined);
    return stages ? { kind: 'aggregate', ...target, stages } : null;
  }
  const own = (key: string) => (Object.hasOwn(args, key) ? args[key] : undefined);
  const queryRaw = documentText(own('filter'), '{}');
  // A count takes a filter only.
  const sort = tool === 'find' ? documentText(own('sort'), '') : '';
  const projectionRaw = tool === 'find' ? documentText(own('projection'), '') : '';
  if (queryRaw === null || sort === null || projectionRaw === null) return null;
  const limit = tool === 'find' ? limitText(own('limit')) : '';
  const skip = tool === 'find' ? skipText(own('skip')) : '';
  return { kind: 'find', ...target, queryRaw, sort, projectionRaw, limit, skip };
}

/**
 * What Open as query (and History's Load) fills a tab with, or null when the
 * row offers Copy only: anything but an `ok` find, count or aggregate, a
 * request cut at the size cap, a request that does not parse into that
 * tool's shape, or a row with no Connection, database or collection.
 */
export function querySeed(row: AgentCallRow): QuerySeed | null {
  if (row.outcome !== 'ok' || !OPENABLE_TOOLS.has(row.tool)) return null;
  if (row.requestTruncated || row.request === null) return null;
  if (!row.connectionId || !row.database || !row.collection) return null;
  const target: QueryTarget = { connectionId: row.connectionId, database: row.database, collection: row.collection };
  return seedFromRequest(row.tool as 'find' | 'count' | 'aggregate', target, row.request);
}

/**
 * What Open on a Query request fills a tab with (X30 §20): the query main held
 * for it, parsed as Open as query parses a call. Null when it does not parse,
 * which main's checks make a defect rather than an Agent's doing.
 */
export function queryRequestSeed(seed: AgentQueryRequestSeed): QuerySeed | null {
  const target: QueryTarget = { connectionId: seed.connectionId, database: seed.database, collection: seed.collection };
  return seedFromRequest(seed.kind, target, seed.request);
}

/** Open as query is offered only where `querySeed` has something to open. */
export function canOpenAsQuery(row: AgentCallRow): boolean {
  return querySeed(row) !== null;
}

/**
 * A find seed as a saved find, so it loads through the one path a saved
 * query takes (`hydrateFindPayload`): the filter, sort, projection, limit and skip
 * the Agent sent. The rest of the tab's builder is cleared: the Agent has no
 * collation, hint or read preference to carry.
 */
export function findSeedPayload(seed: FindSeed): LegacySavedFindPayload {
  return {
    kind: 'find',
    queryRaw: seed.queryRaw,
    builder: {
      conditions: [],
      logic: 'AND',
      sort: seed.sort,
      limit: seed.limit,
      projection: [],
      projectionRaw: seed.projectionRaw,
      skip: seed.skip,
    } as LegacySavedFindPayload['builder'],
  };
}

/** A short session id for display: the first eight characters. */
export function shortId(id: string | null | undefined): string {
  return id ? id.slice(0, 8) : '';
}

/**
 * What an Activity list shows: the `list-calls` filter without its paging. The
 * Time filter is a window, not a time: each read resolves it against the clock.
 */
export type ActivityFilter = Omit<AgentCallsQuery, 'before' | 'limit' | 'since' | 'fields'> & { within?: SinceWindow };

/** The `list-calls` query for a filter: its window resolved to a time against `now`. */
export function callsQuery(filter: ActivityFilter, now: number): Omit<AgentCallsQuery, 'before' | 'limit'> {
  const { within, ...rest } = filter;
  return within ? { ...rest, since: sinceFor(within, now) } : rest;
}

/** Whether a call is inside a Time window read against `now`; every call is when there is no window. */
export function inWindow(call: Pick<AgentCallSummary, 'ts'>, within: SinceWindow | undefined, now: number): boolean {
  return within === undefined || call.ts >= sinceFor(within, now);
}

/**
 * The rows still inside the Time window at `now`: as the clock moves, the
 * oldest age out. The same array when none has, so a list that did not change
 * is not seen as changed.
 */
export function withinWindow<T extends Pick<AgentCallSummary, 'ts'>>(rows: readonly T[], within: SinceWindow | undefined, now: number): readonly T[] {
  if (within === undefined) return rows;
  const from = sinceFor(within, now);
  const kept = rows.filter((r) => r.ts >= from);
  return kept.length === rows.length ? rows : kept;
}

/** Whether a call pushed live belongs in a list read with `filter`, as main's own filter would answer. */
export function callMatches(call: AgentCallSummary, filter: ActivityFilter, now: number = Date.now()): boolean {
  if ((filter.outcome === 'ok' || filter.outcome === 'refused' || filter.outcome === 'failed') && outcomeKind(call.outcome) !== filter.outcome) return false;
  if (!inWindow(call, filter.within, now)) return false;
  const keys = ['sessionId', 'tokenId', 'connectionId', 'database', 'collection', 'tool'] as const;
  return keys.every((k) => filter[k] === undefined || filter[k] === call[k]);
}

/** One Connection a session called, as a pill: reached, or refused or failed with the code in words. */
export interface ReachedConnection {
  connectionId: string;
  label: string;
  tone: 'ok' | 'warn' | 'error';
}

/**
 * The Connections a session reached (X30 §5.2), by name, from `session-reached`
 * (X27 §17.7): one with a call that was neither refused nor failed is a plain
 * pill, whatever else went wrong on it; one without reads "refused, not open"
 * or "failed, timed out" from its newest refusal or failure; one only asked
 * about (no counted call, no problem) reads "asked to open". Sorted by label.
 */
export function reachedConnections(reach: ReadonlyArray<AgentSessionReach>): ReachedConnection[] {
  return reach
    .map((r): ReachedConnection => {
      const name = r.connectionName ?? 'Connection';
      if (r.calls > r.refused + r.failed) return { connectionId: r.connectionId, label: name, tone: 'ok' };
      if (r.lastProblem === null) return { connectionId: r.connectionId, label: `${name} · asked to open`, tone: 'warn' };
      const kind = outcomeKind(r.lastProblem);
      return {
        connectionId: r.connectionId,
        label: `${name} · ${kind === 'failed' ? 'failed' : 'refused'}, ${outcomeWords(r.lastProblem)}`,
        tone: kind === 'failed' ? 'error' : 'warn',
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

const END_REASON_WORDS: Readonly<Record<AgentSessionEndReason, string>> = {
  'client-closed': 'the client closed it',
  'user-ended': 'you ended it',
  'token-revoked': 'its token was revoked',
  'access-off': 'Agent Access was turned off',
  'app-quit': "L'Atelier quit",
  unknown: 'reason not known',
};

/** Why a session ended, in words. */
export function endReasonWords(reason: AgentSessionEndReason | null): string {
  return END_REASON_WORDS[reason ?? 'unknown'];
}

/** Newest first by time, then `id` descending, in code-unit order as main's SQL orders the Read Log. */
export function compareCallRows(a: Pick<AgentCallSummary, 'ts' | 'id'>, b: Pick<AgentCallSummary, 'ts' | 'id'>): number {
  return compareCodeUnits(b.ts, a.ts) || compareCodeUnits(b.id, a.id);
}

/**
 * `rows` (newest first) with `row` in its place: one scan for the id, one
 * binary search and one copy, where sorting the whole list for each call a
 * burst pushes is quadratic. A row already there, by id, leaves the list as it
 * is: a pushed call can come again with another time than the read one.
 */
export function insertCallRow<T extends Pick<AgentCallSummary, 'ts' | 'id'>>(rows: readonly T[], row: T): readonly T[] {
  if (rows.some((r) => r.id === row.id)) return rows;
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (compareCallRows(rows[mid]!, row) < 0) lo = mid + 1;
    else hi = mid;
  }
  return [...rows.slice(0, lo), row, ...rows.slice(lo)];
}
