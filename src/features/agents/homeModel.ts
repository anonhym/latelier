import type { AgentAccessState, AgentCallSummary, AgentSessionInfo, ConnectionSummary, PrivilegeResult } from '@shared/types';
import type { TimeZone } from '../../utils/dateTime';
import { ago } from './agentsTime';
import { outcomeKind } from './outcomeClass';

/** "Used now by" counts the live sessions that called a Connection within this window (X30 §5.1). */
export const USED_NOW_WINDOW_MS = 5 * 60_000;

/** "Reading" in the status bar lasts this long after the last Agent call (X30 §10.3). */
export const READING_WINDOW_MS = 5_000;

/**
 * The status bar's Agent item (X30 §10.3): how many Agents have a live session,
 * and " · reading" while a call landed within `READING_WINDOW_MS`. Null when no
 * Agent is connected, whether Agent Access is on or off: there is nothing to say.
 */
export function agentsStatusText(sessions: ReadonlyArray<Pick<AgentSessionInfo, 'tokenId'>>, reading: boolean): string | null {
  const agents = new Set(sessions.map((s) => s.tokenId)).size;
  if (agents === 0) return null;
  return `${agents} ${agents === 1 ? 'Agent' : 'Agents'} connected${reading ? ' · reading' : ''}`;
}

/** Home's one status line (X30 §5.1). */
export function homeStatusLine(state: Pick<AgentAccessState, 'enabled' | 'bridgeInstalled' | 'sessions'>): string {
  if (!state.enabled) return 'Agent Access is off';
  if (!state.bridgeInstalled) return 'Bridge not installed';
  const n = state.sessions.length;
  if (n === 0) return 'Agent Access is on · no live sessions';
  const agents = new Set(state.sessions.map((s) => s.tokenId)).size;
  return `Agent Access is on · ${n} live ${n === 1 ? 'session' : 'sessions'} from ${agents} ${agents === 1 ? 'Agent' : 'Agents'}`;
}

export type SetupStepId = 'enable' | 'share' | 'connect';

export interface SetupStep {
  id: SetupStepId;
  label: string;
  done: boolean;
}

/**
 * The first-run checklist, each step ticked from real state. It is shown
 * while any step is not done, so turning Agent Access off later brings it
 * back with the other two still ticked.
 */
export function setupSteps(input: { enabled: boolean; anyShared: boolean; anySessionEver: boolean }): SetupStep[] {
  return [
    { id: 'enable', label: 'Turn on Agent Access', done: input.enabled },
    { id: 'share', label: 'Share a Connection', done: input.anyShared },
    { id: 'connect', label: 'Connect an Agent', done: input.anySessionEver },
  ];
}

export function showSetup(steps: readonly SetupStep[]): boolean {
  return steps.some((s) => !s.done);
}

/** What the Agent Read Log says about one Connection: its last call and who called it lately. */
export interface ConnectionActivity {
  lastAt: string;
  lastOutcome: string;
  /** Session id → its newest call on this Connection. */
  recent: Map<string, string>;
  /**
   * The Read Log could not be read for this Connection, so nothing here says
   * when it was last called. A call pushed live clears it: that call is the newest.
   */
  failed?: boolean;
}

/** A Connection whose read failed: no call known, and Home says so instead of "never". */
export function markFailed(into: ReadonlyMap<string, ConnectionActivity>, id: string): Map<string, ConnectionActivity> {
  const out = new Map(into);
  const known = into.get(id);
  // A call already folded in from the live push stays: it is the newest, and the failed read only lacks older rows.
  if (!known) out.set(id, { lastAt: '', lastOutcome: '', recent: new Map(), failed: true });
  return out;
}

/** Retrying a failed Connection: its failed record goes, so the fresh rows fold in as a first read. */
export function markRead(into: ReadonlyMap<string, ConnectionActivity>, id: string): ReadonlyMap<string, ConnectionActivity> {
  if (!into.get(id)?.failed) return into;
  const out = new Map(into);
  out.delete(id);
  return out;
}

/**
 * Folds Read Log rows (any order) into one record per Connection. Rows
 * with no Connection are skipped. Folding new rows into an existing map
 * keeps the newest of each.
 */
export function foldActivity(
  rows: ReadonlyArray<Pick<AgentCallSummary, 'connectionId' | 'sessionId' | 'ts' | 'outcome'>>,
  into: ReadonlyMap<string, ConnectionActivity> = new Map(),
): Map<string, ConnectionActivity> {
  const out = new Map<string, ConnectionActivity>();
  for (const [id, a] of into) out.set(id, { ...a, recent: new Map(a.recent) });
  for (const row of rows) {
    if (!row.connectionId) continue;
    let a = out.get(row.connectionId);
    if (!a) {
      a = { lastAt: row.ts, lastOutcome: row.outcome, recent: new Map() };
      out.set(row.connectionId, a);
    } else if (row.ts > a.lastAt) {
      a.lastAt = row.ts;
      a.lastOutcome = row.outcome;
      // A failed read has no last call; a row that names one ends the failure.
      delete a.failed;
    }
    if (row.sessionId) {
      const seen = a.recent.get(row.sessionId);
      if (seen === undefined || row.ts > seen) a.recent.set(row.sessionId, row.ts);
    }
  }
  return out;
}

export type StatusTone = 'ok' | 'warn' | 'neutral';

export interface ConnectionRow {
  id: string;
  name: string;
  shared: boolean;
  open: boolean;
  status: string;
  tone: StatusTone;
  privilege: PrivilegeResult | undefined;
  /** The Agents that asked for it while it was closed; non-empty tints the row. */
  askedBy: string[];
  usedNowBy: string;
  lastCall: string;
  /** The Read Log could not be read for it: the cell offers Retry. */
  lastCallFailed: boolean;
  /** When an Agent last called it, as epoch ms; 0 when none is known. For sorting only. */
  lastCallAt: number;
  /** An Agent has called this Connection: the Last Agent call cell opens its activity. */
  hasCall: boolean;
  /**
   * Open, on a Connection that is not open and not being opened, shared or not.
   * An errored one offers it too: pressing it connects again. Opening never shares.
   */
  showOpen: boolean;
}

/**
 * The Status cell: a connect in flight and a failed one say so whether or not
 * the Connection is shared; otherwise it is open or not, and shared or not.
 */
function statusOf(shared: boolean, open: boolean, runtime: ConnectionSummary['status']): { status: string; tone: StatusTone } {
  if (runtime === 'connecting') return { status: 'Connecting…', tone: 'neutral' };
  if (runtime === 'error') return { status: 'Error', tone: 'warn' };
  if (shared) return open ? { status: 'Open · reachable', tone: 'ok' } : { status: 'Not open', tone: 'warn' };
  return { status: open ? 'Open · not shared' : 'Closed · not shared', tone: 'neutral' };
}

/** "2 sessions · laptop-claude, cursor-work" for the live sessions that called within the window, else "—". */
export function usedNowText(
  activity: ConnectionActivity | undefined,
  live: ReadonlyArray<{ id: string; tokenName: string }>,
  now: number,
): string {
  if (!activity) return '—';
  const callers = live.filter((s) => {
    const at = activity.recent.get(s.id);
    return at !== undefined && now - new Date(at).getTime() <= USED_NOW_WINDOW_MS;
  });
  if (callers.length === 0) return '—';
  const names = [...new Set(callers.map((s) => s.tokenName))].sort((a, b) => a.localeCompare(b));
  return `${callers.length} ${callers.length === 1 ? 'session' : 'sessions'} · ${names.join(', ')}`;
}

/** "2m ago", "refused · 2m ago", "failed · 2m ago", "never", or "could not read" when the log could not be. */
export function lastCallText(activity: ConnectionActivity | undefined, now: number, timeZone: TimeZone): string {
  if (!activity) return 'never';
  if (activity.failed) return 'could not read';
  const when = ago(activity.lastAt, now, timeZone);
  const kind = outcomeKind(activity.lastOutcome);
  return kind === 'refused' || kind === 'failed' ? `${kind} · ${when}` : when;
}

/**
 * Home's table (X30 §5.1): every saved Connection, shared ones first, then by
 * name. A Connection is open only when it is `connected`.
 */
export function connectionRows(input: {
  connections: ReadonlyArray<Pick<ConnectionSummary, 'id' | 'name' | 'status' | 'shareWithAgents'>>;
  state: Pick<AgentAccessState, 'privilege' | 'sessions' | 'connectionRequests'>;
  activity: ReadonlyMap<string, ConnectionActivity>;
  now: number;
  timeZone: TimeZone;
}): ConnectionRow[] {
  const { connections, state, activity, now, timeZone } = input;
  return [...connections]
    .sort((a, b) => {
      const byShare = Number(!!b.shareWithAgents) - Number(!!a.shareWithAgents);
      return byShare !== 0 ? byShare : a.name.localeCompare(b.name);
    })
    .map((c) => {
      const shared = !!c.shareWithAgents;
      const open = c.status === 'connected';
      const askedBy = [
        ...new Set(state.connectionRequests.filter((r) => r.connectionId === c.id).map((r) => r.tokenName ?? 'an Agent')),
      ];
      const a = activity.get(c.id);
      return {
        id: c.id,
        name: c.name,
        shared,
        open,
        ...statusOf(shared, open, c.status),
        privilege: state.privilege[c.id],
        askedBy,
        usedNowBy: usedNowText(a, state.sessions, now),
        lastCall: lastCallText(a, now, timeZone),
        lastCallFailed: a?.failed === true,
        lastCallAt: a && !a.failed ? new Date(a.lastAt).getTime() || 0 : 0,
        hasCall: a !== undefined && !a.failed,
        showOpen: !open && c.status !== 'connecting',
      };
    });
}

/** The pill a privilege result reads as in the table (X27 §3.3). */
export function privilegePill(result: PrivilegeResult | undefined): { label: string; tone: StatusTone } | null {
  if (!result) return null;
  if (result.kind === 'read-only') return { label: 'read-only', tone: 'ok' };
  if (result.kind === 'beyond-read') return { label: 'can write', tone: 'warn' };
  return { label: 'cannot verify', tone: 'warn' };
}

export type ConnectionSortKey = 'name' | 'status' | 'lastCall';
export interface ConnectionSort {
  key: ConnectionSortKey;
  dir: 'asc' | 'desc';
}

/** Rows whose name contains the typed text, ignoring case and surrounding spaces. A blank query keeps every row. */
export function filterConnectionRows<T extends Pick<ConnectionRow, 'name'>>(rows: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return q === '' ? [...rows] : rows.filter((r) => r.name.toLowerCase().includes(q));
}

/**
 * Rows ordered by one column. With no sort the given order stands (shared first, then name). Ties fall back to the
 * name so the order never jumps. Ascending is A to Z, open before closed, and most recent call first.
 */
export function sortConnectionRows<T extends Pick<ConnectionRow, 'name' | 'open' | 'lastCallAt'>>(rows: readonly T[], sort: ConnectionSort | null): T[] {
  if (!sort) return [...rows];
  const sign = sort.dir === 'asc' ? 1 : -1;
  const by = (a: T, b: T): number => {
    if (sort.key === 'name') return a.name.localeCompare(b.name);
    if (sort.key === 'status') return Number(b.open) - Number(a.open);
    return b.lastCallAt - a.lastCallAt;
  };
  return [...rows].sort((a, b) => sign * by(a, b) || a.name.localeCompare(b.name));
}

/** Clicking a header: first click sorts ascending, the next descending, the third returns to the default order. */
export function nextSort(current: ConnectionSort | null, key: ConnectionSortKey): ConnectionSort | null {
  if (!current || current.key !== key) return { key, dir: 'asc' };
  return current.dir === 'asc' ? { key, dir: 'desc' } : null;
}
