import type { AgentCallsQuery, AgentSessionSort, AgentSessionsQuery } from '@shared/types';
import { FAILED_OUTCOME_SQL, REFUSED_OUTCOME_SQL } from './outcomeClass.ts';

/**
 * The SQL filters behind `agentAccess:list-calls` and `list-sessions`
 * (X27 §16.5), kept apart from the repositories so the mapping from a
 * validated query to clauses can be tested without a database. Every value is
 * bound by name; only column names and fixed literals are written into the SQL.
 */
export interface SqlFilter {
  /** Empty, or `WHERE …`. */
  where: string;
  params: Record<string, string | number>;
}

const CALL_COLUMNS = [
  ['sessionId', 'session_id'],
  ['tokenId', 'token_id'],
  ['connectionId', 'connection_id'],
  ['database', 'database'],
  ['collection', 'collection'],
  ['tool', 'tool'],
] as const;

function filter(clauses: string[], params: Record<string, string | number>): SqlFilter {
  return { where: clauses.length === 0 ? '' : `WHERE ${clauses.join(' AND ')}`, params };
}

/** Newest first on `(ts, id)`: `before` is the last row of the previous page, and the next page starts strictly after it. */
export function callsFilter(query: AgentCallsQuery): SqlFilter {
  const clauses: string[] = [];
  const params: Record<string, string | number> = {};
  for (const [key, column] of CALL_COLUMNS) {
    const value = query[key];
    if (value === undefined) continue;
    clauses.push(`${column} = @${key}`);
    params[key] = value;
  }
  if (query.outcome === 'ok') clauses.push("outcome = 'ok'");
  else if (query.outcome === 'refused') clauses.push(REFUSED_OUTCOME_SQL);
  else if (query.outcome === 'failed') clauses.push(FAILED_OUTCOME_SQL);
  if (query.since !== undefined) {
    clauses.push('ts >= @since');
    params.since = query.since;
  }
  if (query.before) {
    clauses.push('(ts < @beforeTs OR (ts = @beforeTs AND id < @beforeId))');
    params.beforeTs = query.before.ts;
    params.beforeId = query.before.id;
  }
  return filter(clauses, params);
}

/** The sort an absent `sort` means. */
export const DEFAULT_SESSION_SORT: AgentSessionSort = 'started';

/**
 * The column or expression each sort orders by. The expression for `lastCall`
 * is spelled exactly as migration 024's indexes spell it, so the planner can
 * use them: a different spelling would still be correct, but would sort.
 */
const SESSION_SORT_SQL: Record<AgentSessionSort, string> = {
  started: 'started_at',
  lastCall: 'COALESCE(last_call_at, started_at)',
  calls: 'call_count',
};

/** The `ORDER BY` of a sessions page: the sort descending, then `id` descending. */
export function sessionsOrderBy(sort: AgentSessionSort | undefined): string {
  return `ORDER BY ${SESSION_SORT_SQL[sort ?? DEFAULT_SESSION_SORT]} DESC, id DESC`;
}

/** The cursor key of a row for a sort: what the next page must come strictly after. */
export function sessionSortKey(
  row: { startedAt: string; lastCallAt: string | null; callCount: number },
  sort: AgentSessionSort | undefined,
): string | number {
  switch (sort ?? DEFAULT_SESSION_SORT) {
    case 'started':
      return row.startedAt;
    case 'lastCall':
      return row.lastCallAt ?? row.startedAt;
    case 'calls':
      return row.callCount;
  }
}

/** Whether a cursor key has the type its sort compares with: a number for `calls`, text otherwise. */
export function sessionKeyFitsSort(key: string | number, sort: AgentSessionSort | undefined): boolean {
  return (sort ?? DEFAULT_SESSION_SORT) === 'calls' ? typeof key === 'number' : typeof key === 'string';
}

/**
 * The filters of a sessions page. The cursor is keyed by the sort
 * (`sessionsOrderBy`): the next page starts strictly after `(key, id)` in
 * descending order. `hideEmpty` leaves out ended sessions with no call, never
 * a live one.
 */
export function sessionsFilter(query: AgentSessionsQuery): SqlFilter {
  const clauses: string[] = [];
  const params: Record<string, string | number> = {};
  if (query.tokenId !== undefined) {
    clauses.push('token_id = @tokenId');
    params.tokenId = query.tokenId;
  }
  if (!query.includeEnded) clauses.push('ended_at IS NULL');
  if (query.hideEmpty === true) clauses.push('NOT (ended_at IS NOT NULL AND call_count = 0)');
  if (query.hasProblems === true) clauses.push('(refused_count + failed_count) > 0');
  if (query.before) {
    const key = SESSION_SORT_SQL[query.sort ?? DEFAULT_SESSION_SORT];
    clauses.push(`(${key} < @beforeKey OR (${key} = @beforeKey AND id < @beforeId))`);
    params.beforeKey = query.before.key;
    params.beforeId = query.before.id;
  }
  return filter(clauses, params);
}

/**
 * Whether a stored request is the marker `capRequestJson` writes in place of
 * one over the cap. An Agent can send `{"truncated":true}` itself, so only the
 * marker's whole shape counts: exactly those three keys, and a size over the cap.
 */
export function isTruncatedMarker(text: string, capBytes: number): boolean {
  if (!text.startsWith('{"truncated":true,')) return false;
  let value: Record<string, unknown>;
  try {
    // Text that opens with `{` parses to an object or not at all.
    value = JSON.parse(text) as Record<string, unknown>;
  } catch {
    // Not JSON, so not the marker, which is always written by JSON.stringify.
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === 3 &&
    value.truncated === true &&
    typeof value.bytes === 'number' &&
    value.bytes > capBytes &&
    typeof value.head === 'string'
  );
}
