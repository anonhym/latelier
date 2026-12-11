// X27 §17.7, X30 §19: the reads that need no request ask for the summary, and a
// head refresh reads only as many rows as were pushed.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { callRow } from '../helpers/agentProposalFixture';
import { readRecentCalls } from '../../src/features/agents/useConnectionActivity';
import { useActivityRows } from '../../src/features/agents/useActivity';
import type { AgentCallRow, AgentCallSummary, AgentCallsQuery } from '@shared/types';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('reading recent calls for Home', () => {
  it('asks for the summary on every page: Home shows no request', async () => {
    const queries: AgentCallsQuery[] = [];
    const now = Date.now();
    const page = (n: number, ts: number) => Array.from({ length: n }, (_, i) => callRow({ id: `r${ts}-${i}`, ts: new Date(ts - i).toISOString() }));
    installAtelierMock({
      agentAccess: {
        listCalls: async (q) => {
          queries.push(q);
          // Two full pages inside the window, then an empty one.
          return queries.length === 1 ? page(50, now - 1000) : queries.length === 2 ? page(50, now - 2000) : [];
        },
      },
    });
    const rows = await readRecentCalls('c-shop', now);
    expect(rows).toHaveLength(100);
    expect(queries).toHaveLength(3);
    expect(queries.every((q) => q.fields === 'summary' && q.connectionId === 'c-shop')).toBe(true);
  });
});

describe('the head refresh of an Activity list', () => {
  function Harness() {
    const { rows } = useActivityRows({ outcome: 'all', sessionId: 's1' });
    return <div data-testid="rows">{rows.map((r) => r.id).join(',')}</div>;
  }

  it('reads a page first, then only as many rows as were pushed, and still with the request', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const queries: AgentCallsQuery[] = [];
    const listeners = new Set<(c: AgentCallSummary) => void>();
    const stored: AgentCallRow[] = [];
    installAtelierMock({
      agentAccess: {
        listCalls: async (q) => {
          queries.push(q);
          return stored.slice(0, q.limit);
        },
        onCall: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      },
    });
    render(<Harness />);
    await waitFor(() => expect(queries).toHaveLength(1));
    expect(queries[0]).toMatchObject({ limit: 50 });
    const pushed = [3, 2, 1].map((n) => callRow({ id: `p${n}`, sessionId: 's1', ts: new Date(Date.now() + n).toISOString() }));
    stored.unshift(...pushed);
    act(() => {
      for (const c of pushed) listeners.forEach((l) => l(c));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(queries).toHaveLength(2);
    expect(queries[1]!.limit).toBe(3);
    // The request is what the pushed rows wait for: the refresh is not a summary read.
    expect(queries[1]!.fields).toBeUndefined();
    expect(screen.getByTestId('rows').textContent).toBe('p3,p2,p1');
  });

  it('never asks for more than 200 rows', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const queries: AgentCallsQuery[] = [];
    const listeners = new Set<(c: AgentCallSummary) => void>();
    installAtelierMock({
      agentAccess: {
        listCalls: async (q) => {
          queries.push(q);
          return [];
        },
        onCall: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      },
    });
    render(<Harness />);
    await waitFor(() => expect(queries).toHaveLength(1));
    act(() => {
      for (let i = 0; i < 260; i++) listeners.forEach((l) => l(callRow({ id: `q${i}`, sessionId: 's1', ts: new Date(Date.now() + i).toISOString() })));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    expect(queries[1]!.limit).toBe(200);
  });
});
