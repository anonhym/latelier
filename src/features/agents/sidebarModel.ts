import type { AgentSessionInfo, AgentSessionRow, AgentTokenInfo } from '@shared/types';
import { folderLastSegment } from './agentsPage';
import { shortId } from './activityRow';
import type { TimeZone } from '../../utils/dateTime';
import { ago, clock, dayWord, elapsedShort } from './agentsTime';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/** The ended sessions an Agent row lists before **Show all** (X30 §3). */
export const ENDED_SHOWN = 5;

export interface AgentRow {
  id: string;
  name: string;
  /** Its live sessions, newest first. */
  live: AgentSessionInfo[];
  /** "2 live", "last seen 2d ago" or "never connected". */
  meta: string;
}

/** One row per Agent Token, by name, with its live sessions (X30 §3). */
export function agentRows(
  tokens: ReadonlyArray<AgentTokenInfo>,
  sessions: ReadonlyArray<AgentSessionInfo>,
  now: number,
  timeZone: TimeZone,
): AgentRow[] {
  return [...tokens]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => {
      const live = sessions
        .filter((s) => s.tokenId === t.id)
        .sort((a, b) => compareCodeUnits(b.startedAt, a.startedAt));
      const meta =
        live.length > 0
          ? `${live.length} live`
          : t.lastUsedAt
            ? `last seen ${ago(t.lastUsedAt, now, timeZone)}`
            : 'never connected';
      return { id: t.id, name: t.name, live, meta };
    });
}

const callsText = (n: number): string => `${n} ${n === 1 ? 'call' : 'calls'}`;

/** A live session's second line: "shop-api · 34 min · 12 calls", or the client's version when no folder was reported. */
export function liveSessionLine(
  session: Pick<AgentSessionInfo, 'folder' | 'clientVersion' | 'startedAt' | 'callCount'>,
  now: number,
): string {
  const where = folderLastSegment(session.folder) ?? session.clientVersion;
  const since = elapsedShort(session.startedAt, now);
  return `${where ? `${where} · ${since}` : since} · ${callsText(session.callCount)}`;
}

/** "ended · today 09:12–09:40 · 12 calls". */
export function endedSessionLine(session: Pick<AgentSessionRow, 'startedAt' | 'endedAt' | 'callCount'>, now: number, timeZone: TimeZone): string {
  const end = session.endedAt ? `–${clock(session.endedAt, timeZone)}` : '';
  return `ended · ${dayWord(session.startedAt, now, timeZone)} ${clock(session.startedAt, timeZone)}${end} · ${callsText(session.callCount)}`;
}

/** The first line of an ended row: the folder's last segment, else the client, else "Unknown client". */
export function endedSessionTitle(session: Pick<AgentSessionRow, 'folder' | 'clientName'>): string {
  return folderLastSegment(session.folder) ?? session.clientName ?? 'Unknown client';
}

/** A problem marker on a session row: the tint and the words a screen reader gets. */
export interface SessionMarker {
  kind: 'refused' | 'failed';
  label: string;
}

/** "has refused calls" and "has failed calls", for the counts that are non-zero. */
export function sessionMarkers(session: Pick<AgentSessionInfo, 'refusedCount' | 'failedCount'>): SessionMarker[] {
  const out: SessionMarker[] = [];
  if (session.refusedCount > 0) out.push({ kind: 'refused', label: 'has refused calls' });
  if (session.failedCount > 0) out.push({ kind: 'failed', label: 'has failed calls' });
  return out;
}

/**
 * A session row's accessible name: the client, live or ended, the line under
 * it, then the markers. The markers are drawn as dots, so the name is the only
 * place a screen reader hears "has refused calls".
 */
export function sessionRowLabel(client: string, state: 'live' | 'ended', line: string, markers: ReadonlyArray<SessionMarker>): string {
  return [client, state, line, ...markers.map((m) => m.label)].join(', ');
}

/** The tooltip of a session row: the client, the full folder and the short id, one per line. Every part is untrusted text. */
export function sessionTooltip(session: Pick<AgentSessionInfo, 'id' | 'clientName' | 'clientVersion' | 'folder'>): string {
  const client = [session.clientName ?? 'Unknown client', session.clientVersion].filter(Boolean).join(' ');
  return [client, session.folder, shortId(session.id)].filter((line) => line !== null && line !== '').join('\n');
}

/**
 * The ended rows to draw under an Agent and whether **Show all** is needed.
 * An ended session with no call is never listed (X30 §19.4); the read leaves
 * them out already, and a row kept from before still goes.
 */
export function endedSlice(rows: ReadonlyArray<AgentSessionRow>): { shown: AgentSessionRow[]; more: boolean } {
  const ended = rows.filter((r) => r.endedAt !== null && r.callCount > 0);
  return { shown: ended.slice(0, ENDED_SHOWN), more: ended.length > ENDED_SHOWN };
}

/** "Show all (61)": the Agent's stored sessions, empty ones included. */
export function showAllLabel(sessionCount: number): string {
  return `Show all (${sessionCount})`;
}

/**
 * Whether an Agent row is expanded: the user's own choice this run, else
 * expanded while it has a live session (X30 §3).
 */
export function isExpanded(row: Pick<AgentRow, 'id' | 'live'>, choices: ReadonlyMap<string, boolean>): boolean {
  return choices.get(row.id) ?? row.live.length > 0;
}
