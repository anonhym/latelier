// A `listSessions` that answers as main does (X27 §17.7): the sort, its keyset
// cursor, hidden empties, only-with-problems and the folder match, so a
// component test over hundreds of sessions exercises real paging.
import { vi } from 'vitest';
import type { AgentSessionDetail, AgentSessionRow, AgentSessionsQuery } from '@shared/types';
import { compareSessions, sessionKey } from '../../src/features/agents/sessionList';

export interface SessionsFake {
  rows: AgentSessionRow[];
  queries: AgentSessionsQuery[];
  listSessions: ReturnType<typeof vi.fn<(q: AgentSessionsQuery) => Promise<AgentSessionRow[]>>>;
  /** One session by id, with no neighbours: what `get-session` answers. */
  getSession: ReturnType<typeof vi.fn<(input: { id: string }) => Promise<AgentSessionDetail | null>>>;
}

/** Whether `a` comes after the cursor in the sort's descending order. */
function afterCursor(row: AgentSessionRow, sort: NonNullable<AgentSessionsQuery['sort']>, before: { key: string | number; id: string }): boolean {
  const key = sessionKey(row, sort);
  if (typeof key === 'number') return key < (before.key as number) || (key === before.key && row.id < before.id);
  return key < String(before.key) || (key === before.key && row.id < before.id);
}

export function sessionsFake(initial: AgentSessionRow[]): SessionsFake {
  const fake: SessionsFake = {
    rows: [...initial],
    queries: [],
    listSessions: vi.fn(async (q: AgentSessionsQuery) => {
      fake.queries.push(q);
      const sort = q.sort ?? 'started';
      const needle = q.folder?.toLowerCase();
      let rows = fake.rows.filter((r) => (q.tokenId ? r.tokenId === q.tokenId : true));
      if (!q.includeEnded) rows = rows.filter((r) => r.endedAt === null);
      if (q.hideEmpty) rows = rows.filter((r) => r.endedAt === null || r.callCount > 0);
      if (q.hasProblems) rows = rows.filter((r) => r.refusedCount + r.failedCount > 0);
      if (needle !== undefined) rows = rows.filter((r) => (r.folder ?? '').toLowerCase().includes(needle));
      rows = [...rows].sort(compareSessions(sort));
      if (q.before) {
        const before = q.before;
        rows = rows.filter((r) => afterCursor(r, sort, before));
      }
      return rows.slice(0, q.limit);
    }),
    getSession: vi.fn(async ({ id }: { id: string }) => {
      const session = fake.rows.find((r) => r.id === id);
      return session ? { session, olderId: null, newerId: null } : null;
    }),
  };
  return fake;
}

/** `count` stored sessions of one Agent, newest first by index; every `empty`-th is ended with no call. */
export function seedSessions(count: number, over: (i: number) => Partial<AgentSessionRow> = () => ({})): AgentSessionRow[] {
  const base = Date.UTC(2026, 10, 27, 10, 0);
  return Array.from({ length: count }, (_, i) => {
    const startedAt = new Date(base - i * 60_000).toISOString();
    const row: AgentSessionRow = {
      id: `s${String(i).padStart(4, '0')}`,
      tokenId: 't1',
      tokenName: 'laptop-claude',
      clientName: 'claude-code',
      clientVersion: '2',
      folder: '~/Projects/shop-api',
      startedAt,
      endedAt: new Date(base - i * 60_000 + 30_000).toISOString(),
      endReason: 'client-closed',
      callCount: 3,
      refusedCount: 0,
      failedCount: 0,
      lastCallAt: startedAt,
      ...over(i),
    };
    return row;
  });
}
