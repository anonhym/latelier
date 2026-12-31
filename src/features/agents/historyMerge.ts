import type { AgentCallRow, RecentKind } from '@shared/types';
import type { MergedRecentQuery } from '../../pages/Workspace/views/recentRuns';
import { queryPreview } from '../../pages/Workspace/views/recentRuns';
import { querySeed, shortId, type QuerySeed } from './activityRow';

/**
 * A collection's two histories with the Agent calls on it (X30 §9): the user's
 * own runs merged by time with the Agent's finds and counts (Documents), or
 * with its aggregations (Aggregation). Agent rows are read from the Agent Read
 * Log; nothing is written to the user's history.
 */

export type HistoryFilter = 'all' | 'mine' | 'agents';

export const HISTORY_FILTERS: ReadonlyArray<{ value: HistoryFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'agents', label: 'Agents' },
];

/** The Agent tools each history lists. */
export const HISTORY_TOOLS: Readonly<Record<RecentKind, readonly string[]>> = {
  find: ['find', 'count'],
  aggregation: ['aggregate'],
};

export interface AgentHistoryRow {
  kind: 'agent';
  key: string;
  at: string;
  call: AgentCallRow;
  /** What Load fills the editor with; null when the row offers Copy only. */
  seed: QuerySeed | null;
  /** The row's text: the filter or the stages it ran, else the request as stored. Untrusted text. */
  preview: string;
}

export interface MineHistoryRow {
  kind: 'mine';
  key: string;
  at: string;
  item: MergedRecentQuery;
}

export type HistoryRow = MineHistoryRow | AgentHistoryRow;

/** What a seed loads, as text; a pipeline reads as the user's own rows do. Empty for a pipeline with no stage. */
function seedText(seed: QuerySeed): string {
  return seed.kind === 'find' ? seed.queryRaw : queryPreview({ kind: 'aggregation', stages: seed.stages })!;
}

/** One Agent call as a row of the `kind` history, or null for a tool that history does not list. */
export function agentHistoryRow(call: AgentCallRow, kind: RecentKind): AgentHistoryRow | null {
  if (!HISTORY_TOOLS[kind].includes(call.tool)) return null;
  const seed = querySeed(call);
  const preview = (seed && seedText(seed)) || (call.request ?? '');
  return { kind: 'agent', key: `agent:${call.id}`, at: call.ts, call, seed, preview };
}

function time(iso: string): number {
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : 0;
}

/**
 * The rows the filter keeps, newest first. Agent calls are deduplicated by
 * id, so a page read twice never shows a call twice.
 */
export function mergeHistory(
  mine: readonly MergedRecentQuery[],
  calls: readonly AgentCallRow[],
  filter: HistoryFilter,
  kind: RecentKind,
): HistoryRow[] {
  const rows: HistoryRow[] = [];
  if (filter !== 'agents') for (const item of mine) rows.push({ kind: 'mine', key: `mine:${item.id}`, at: item.ranAt, item });
  if (filter !== 'mine') {
    const ids = new Set<string>();
    for (const call of calls) {
      if (ids.has(call.id)) continue;
      ids.add(call.id);
      const row = agentHistoryRow(call, kind);
      if (row) rows.push(row);
    }
  }
  // The sort is stable: rows at the same instant keep their own order.
  return rows.sort((a, b) => time(b.at) - time(a.at));
}

/** The text a History search looks in. */
export function historyRowText(row: HistoryRow): string {
  return row.kind === 'mine' ? (queryPreview(row.item.payload) ?? '') : row.preview;
}

/** Rows whose text holds the search, ignoring case; every row for a blank search. */
export function searchHistory(rows: readonly HistoryRow[], search: string): HistoryRow[] {
  // A blank search is in every text.
  const needle = search.trim().toLowerCase();
  return rows.filter((row) => historyRowText(row).toLowerCase().includes(needle));
}

/** The chip on an Agent row: "Agent · claude-code". */
export function agentChip(call: Pick<AgentCallRow, 'clientName'>): string {
  return `Agent · ${call.clientName ?? 'unknown client'}`;
}

/** The chip's tooltip: the Agent and its session. */
export function agentChipTooltip(call: Pick<AgentCallRow, 'tokenName' | 'sessionId'>): string {
  const agent = call.tokenName ?? 'An Agent';
  return call.sessionId ? `${agent} · session ${shortId(call.sessionId)}` : agent;
}

/**
 * What Enter or a click does on a row: run a find of the user's, load a
 * pipeline of the user's or a call of an Agent's, or nothing for Copy only.
 */
export function rowAction(row: HistoryRow): 'run' | 'load' | 'none' {
  if (row.kind === 'mine') return row.item.kind === 'aggregation' ? 'load' : 'run';
  // A seed exists only for an `ok`, uncut call with no write stage: a refused or cut row has none.
  return row.seed ? 'load' : 'none';
}
