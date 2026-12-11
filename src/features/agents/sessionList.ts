import type { AgentSessionInfo, AgentSessionRow, AgentSessionSort } from '@shared/types';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/** The sort's cursor key of a row (X27 §17.7): its start, its last call or start, or its call count. */
export function sessionKey(row: Pick<AgentSessionRow, 'startedAt' | 'lastCallAt' | 'callCount'>, sort: AgentSessionSort): string | number {
  if (sort === 'calls') return row.callCount;
  if (sort === 'lastCall') return row.lastCallAt ?? row.startedAt;
  return row.startedAt;
}

/** The cursor that reads the page after `row`. */
export function sessionCursor(row: Pick<AgentSessionRow, 'id' | 'startedAt' | 'lastCallAt' | 'callCount'>, sort: AgentSessionSort): { key: string | number; id: string } {
  return { key: sessionKey(row, sort), id: row.id };
}

/**
 * Code-unit order, as SQLite's BINARY collation sorts the keys and ids main
 * pages by: `localeCompare` would put a hyphen, a capital or an accent
 * elsewhere and the two lists would disagree on ties.
 */
const cmp = (a: string | number, b: string | number): number =>
  typeof a === 'number' && typeof b === 'number' ? a - b : compareCodeUnits(String(a), String(b));

/** What a session is ordered by. */
type SortedSession = Pick<AgentSessionRow, 'id' | 'startedAt' | 'lastCallAt' | 'callCount'>;

/** Descending by the sort's key, `id` descending breaking ties, as main orders. */
export function compareSessions<T extends SortedSession>(sort: AgentSessionSort): (a: T, b: T) => number {
  return (a, b) => cmp(sessionKey(b, sort), sessionKey(a, sort)) || cmp(b.id, a.id);
}

/** What the page's filters leave in, applied to rows already loaded (a live row that just ended with no call must go). */
export interface SessionListFilter {
  hideEmpty: boolean;
  hasProblems: boolean;
  /** The folder filter as typed (trimmed); matched case-insensitively against the display form, as main does. */
  folder?: string;
}

/** Whether a loaded row still passes the filters main applied when it was read. */
export function passesFilter(
  row: Pick<AgentSessionRow, 'endedAt' | 'callCount' | 'refusedCount' | 'failedCount' | 'folder'>,
  filter: SessionListFilter,
): boolean {
  if (filter.folder && !(row.folder ?? '').toLowerCase().includes(filter.folder.toLowerCase())) return false;
  if (filter.hideEmpty && row.endedAt !== null && row.callCount === 0) return false;
  if (filter.hasProblems && row.refusedCount + row.failedCount === 0) return false;
  return true;
}

/**
 * Merges `incoming` into `loaded` by id, the incoming copy replacing an earlier
 * one, in the sort's order. A row can come back on a later page when its key
 * moved between reads (a live session under `lastCall` or `calls`), and it
 * must show once, with its newest values.
 */
export function mergeSessions(
  loaded: readonly AgentSessionRow[],
  incoming: readonly AgentSessionRow[],
  sort: AgentSessionSort,
  filter: SessionListFilter,
): AgentSessionRow[] {
  const byId = new Map<string, AgentSessionRow>();
  for (const r of loaded) byId.set(r.id, r);
  for (const r of incoming) byId.set(r.id, r);
  return [...byId.values()].filter((r) => passesFilter(r, filter)).sort(compareSessions(sort));
}

/**
 * Drops loaded rows that a head read covers and does not list while they are
 * no longer live: such a row stopped matching the filters. A row older than
 * the head's last row was not covered, and stays.
 */
export function dropVanished(
  loaded: readonly AgentSessionRow[],
  head: readonly AgentSessionRow[],
  sort: AgentSessionSort,
  limit: number,
  isLive: (id: string) => boolean,
): AgentSessionRow[] {
  // A short head may be a folder filter's short page, not the whole list: nothing is judged by it.
  if (head.length < limit) return [...loaded];
  const last = head[head.length - 1]!;
  const compare = compareSessions(sort);
  const listed = new Set(head.map((r) => r.id));
  return loaded.filter((r) => listed.has(r.id) || isLive(r.id) || compare(r, last) > 0);
}

/** One count of a row with its tone: refused in the warning tint and failed in the error tint when non-zero. */
export interface CountPart {
  text: string;
  tone: 'neutral' | 'warn' | 'error';
}

/** "{n} calls", "{r} refused", "{f} failed" (X30 §19.3). */
export function callCountParts(row: Pick<AgentSessionRow, 'callCount' | 'refusedCount' | 'failedCount'>): CountPart[] {
  return [
    { text: `${row.callCount} ${row.callCount === 1 ? 'call' : 'calls'}`, tone: 'neutral' },
    { text: `${row.refusedCount} refused`, tone: row.refusedCount > 0 ? 'warn' : 'neutral' },
    { text: `${row.failedCount} failed`, tone: row.failedCount > 0 ? 'error' : 'neutral' },
  ];
}

/** "{n} sessions" and, while empties are hidden, "{e} empty hidden". */
export function sessionsHeader(sessionCount: number, emptySessionCount: number, hidingEmpty: boolean): string {
  const total = `${sessionCount} ${sessionCount === 1 ? 'session' : 'sessions'}`;
  return hidingEmpty && emptySessionCount > 0 ? `${total} · ${emptySessionCount} empty hidden` : total;
}

/** The live counts a stored row of a live session is shown with. */
export type LiveCounts = Pick<AgentSessionInfo, 'callCount' | 'refusedCount' | 'failedCount' | 'lastCallAt'>;

/**
 * Shows a live session's stored row with the live list's counts, which move
 * with each call, and puts the rows in the sort's order again: a live session
 * climbing past others under Calls or Last call takes its new place.
 */
export function overlayLive(
  rows: readonly AgentSessionRow[],
  live: ReadonlyMap<string, LiveCounts>,
  sort: AgentSessionSort,
): AgentSessionRow[] {
  const shown = rows.map((r) => {
    const l = live.get(r.id);
    return l && r.endedAt === null ? { ...r, callCount: l.callCount, refusedCount: l.refusedCount, failedCount: l.failedCount, lastCallAt: l.lastCallAt } : r;
  });
  return shown.sort(compareSessions(sort));
}

/** Whether a live session's counts now show a refusal or a failure. */
export const hasProblem = (s: Pick<AgentSessionInfo, 'refusedCount' | 'failedCount'>): boolean => s.refusedCount + s.failedCount > 0;

/** A live session as a stored row would show it, for the filters and the order. */
function liveAsRow(l: AgentSessionInfo): AgentSessionRow {
  return { ...l, tokenId: l.tokenId, endedAt: null, endReason: null };
}

/**
 * The live sessions that are not in the loaded rows but now belong among
 * them: they pass the filters and sort above the last loaded row (or there
 * is none). Their rows are on a page not read, so the head is read again to
 * bring them in; one that sorts below the last row comes with Show more.
 */
export function climbingLiveIds(
  loaded: readonly AgentSessionRow[],
  live: readonly AgentSessionInfo[],
  sort: AgentSessionSort,
  filter: SessionListFilter,
): string[] {
  const known = new Set(loaded.map((r) => r.id));
  const last = loaded[loaded.length - 1];
  const compare = compareSessions(sort);
  return live
    .filter((l) => !known.has(l.id))
    .map(liveAsRow)
    .filter((r) => passesFilter(r, filter) && (last === undefined || compare(r, last) < 0))
    .map((r) => r.id)
    .sort(compareCodeUnits);
}
