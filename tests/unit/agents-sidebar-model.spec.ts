import { describe, it, expect } from 'vitest';
import {
  ENDED_SHOWN,
  agentRows,
  endedSessionLine,
  endedSessionTitle,
  endedSlice,
  isExpanded,
  liveSessionLine,
  sessionMarkers,
  sessionRowLabel,
  sessionTooltip,
  showAllLabel,
} from '../../src/features/agents/sidebarModel';
import type { AgentSessionInfo, AgentSessionRow, AgentTokenInfo } from '@shared/types';

const NOW = new Date(2026, 10, 27, 12, 0).getTime();
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const token = (id: string, name: string, lastUsedAt?: string): AgentTokenInfo => ({
  id,
  name,
  createdAt: minutesAgo(60 * 24 * 30),
  sessionCount: 0,
  emptySessionCount: 0,
  saveNotesUnreviewed: false,
  unreviewedNoteCount: 0,
  ...(lastUsedAt ? { lastUsedAt } : {}),
});

const live = (over: Partial<AgentSessionInfo>): AgentSessionInfo => ({
  id: 's',
  tokenId: 't1',
  tokenName: 'x',
  clientName: 'claude-code',
  clientVersion: '2.0.1',
  folder: null,
  startedAt: minutesAgo(10),
  callCount: 0,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
  ...over,
});

const row = (over: Partial<AgentSessionRow>): AgentSessionRow => ({
  id: 'r',
  tokenId: 't1',
  tokenName: 'x',
  clientName: 'claude-code',
  clientVersion: null,
  folder: null,
  startedAt: minutesAgo(60),
  endedAt: minutesAgo(30),
  endReason: 'client-closed',
  callCount: 0,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
  ...over,
});

describe('agentRows', () => {
  it('sorts Agents by name and lists each one live sessions, newest first', () => {
    const rows = agentRows(
      [token('t3', 'desktop', minutesAgo(60 * 24 * 2)), token('t1', 'laptop-claude'), token('t2', 'cursor-work'), token('t4', 'Zeta')],
      [
        live({ id: 'a', tokenId: 't1', startedAt: minutesAgo(34) }),
        live({ id: 'b', tokenId: 't1', startedAt: minutesAgo(5) }),
        live({ id: 'c', tokenId: 't2' }),
      ],
      NOW,
      undefined,
    );
    expect(rows.map((r) => [r.name, r.meta])).toEqual([
      ['cursor-work', '1 live'],
      ['desktop', 'last seen 2d ago'],
      ['laptop-claude', '2 live'],
      ['Zeta', 'never connected'],
    ]);
    expect(rows[2]!.live.map((s) => s.id)).toEqual(['b', 'a']);
    // Live sessions order by start in code-unit order too: the later start first.
    const tied = agentRows([token('t1', 'x')], [live({ id: 'p', startedAt: 'B' }), live({ id: 'q', startedAt: 'a' })], NOW, undefined);
    expect(tied[0]!.live.map((s) => s.id)).toEqual(['q', 'p']);
    expect(rows[2]!.id).toBe('t1');
  });
});

describe('liveSessionLine', () => {
  it("shows the folder's last segment, the time since it connected and its calls", () => {
    expect(liveSessionLine(live({ folder: '~/Projects/shop-api', startedAt: minutesAgo(34), callCount: 12 }), NOW)).toBe('shop-api · 34 min · 12 calls');
    expect(liveSessionLine(live({ folder: '~/Projects/shop-api', startedAt: minutesAgo(34), callCount: 1 }), NOW)).toBe('shop-api · 34 min · 1 call');
  });

  it("falls back to the client's version, then to the time alone", () => {
    expect(liveSessionLine(live({ folder: null, clientVersion: '2.0.1', startedAt: minutesAgo(5) }), NOW)).toBe('2.0.1 · 5 min · 0 calls');
    expect(liveSessionLine(live({ folder: null, clientVersion: null, startedAt: minutesAgo(5) }), NOW)).toBe('5 min · 0 calls');
  });
});

describe('endedSessionLine', () => {
  it('reads the day and the span', () => {
    const at = (h: number, m: number, d = 27) => new Date(2026, 10, d, h, m).toISOString();
    expect(endedSessionLine({ startedAt: at(9, 12), endedAt: at(9, 40), callCount: 12 }, NOW, undefined)).toBe('ended · today 09:12–09:40 · 12 calls');
    expect(endedSessionLine({ startedAt: at(18, 0, 26), endedAt: at(18, 5, 26), callCount: 1 }, NOW, undefined)).toBe('ended · yesterday 18:00–18:05 · 1 call');
    expect(endedSessionLine({ startedAt: at(9, 12), endedAt: null, callCount: 0 }, NOW, undefined)).toBe('ended · today 09:12 · 0 calls');
  });
});

describe('endedSessionTitle', () => {
  it("is the folder's last segment, else the client, else Unknown client", () => {
    expect(endedSessionTitle({ folder: '~/Projects/shop-api', clientName: 'cursor' })).toBe('shop-api');
    expect(endedSessionTitle({ folder: null, clientName: 'cursor' })).toBe('cursor');
    expect(endedSessionTitle({ folder: null, clientName: null })).toBe('Unknown client');
  });
});

describe('sessionMarkers', () => {
  it('marks refused and failed calls apart, none when there are none', () => {
    expect(sessionMarkers({ refusedCount: 0, failedCount: 0 })).toEqual([]);
    expect(sessionMarkers({ refusedCount: 2, failedCount: 0 })).toEqual([{ kind: 'refused', label: 'has refused calls' }]);
    expect(sessionMarkers({ refusedCount: 0, failedCount: 1 })).toEqual([{ kind: 'failed', label: 'has failed calls' }]);
    expect(sessionMarkers({ refusedCount: 1, failedCount: 1 }).map((m) => m.kind)).toEqual(['refused', 'failed']);
  });
});

describe('sessionRowLabel', () => {
  it('names the client, its state, the line and each marker, in that order, comma separated', () => {
    expect(sessionRowLabel('claude-code', 'ended', 'shop-api · ended today', [])).toBe('claude-code, ended, shop-api · ended today');
    expect(sessionRowLabel('cursor', 'live', '34 min', sessionMarkers({ refusedCount: 1, failedCount: 2 }))).toBe(
      'cursor, live, 34 min, has refused calls, has failed calls',
    );
  });
});

describe('sessionTooltip', () => {
  it('gives the client, the full folder and the short id, a line each', () => {
    expect(sessionTooltip({ id: '0123456789abcdef', clientName: 'claude-code', clientVersion: '2.0.1', folder: '~/Projects/shop-api' })).toBe(
      'claude-code 2.0.1\n~/Projects/shop-api\n01234567',
    );
  });

  it('leaves out a folder that was not reported and names an unknown client', () => {
    expect(sessionTooltip({ id: '0123456789abcdef', clientName: null, clientVersion: null, folder: null })).toBe('Unknown client\n01234567');
    expect(sessionTooltip({ id: '0123456789abcdef', clientName: 'cursor', clientVersion: null, folder: '' })).toBe('cursor\n01234567');
  });
});

describe('showAllLabel', () => {
  it("carries the Agent's session count", () => {
    expect(showAllLabel(61)).toBe('Show all (61)');
  });
});

describe('endedSlice', () => {
  it('keeps ended rows only, at most five, and says when there are more', () => {
    const ended = Array.from({ length: ENDED_SHOWN }, (_, i) => row({ id: `e${i}`, callCount: 3 }));
    const withLive = [row({ id: 'live', endedAt: null }), ...ended];
    expect(endedSlice(withLive)).toEqual({ shown: ended, more: false });
    const six = [...ended, row({ id: 'e5', callCount: 1 })];
    const slice = endedSlice(six);
    expect(slice.shown.map((r) => r.id)).toEqual(['e0', 'e1', 'e2', 'e3', 'e4']);
    expect(slice.more).toBe(true);
    expect(endedSlice([])).toEqual({ shown: [], more: false });
  });

  it('never lists an ended session with no call, nor counts it toward Show all', () => {
    const empties = Array.from({ length: 7 }, (_, i) => row({ id: `x${i}`, callCount: 0 }));
    expect(endedSlice(empties)).toEqual({ shown: [], more: false });
    const mixed = [row({ id: 'a', callCount: 2 }), ...empties, row({ id: 'b', callCount: 1 })];
    expect(endedSlice(mixed).shown.map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('isExpanded', () => {
  it("follows the user's choice, else expands while there is a live session", () => {
    const withLive = { id: 't1', live: [live({})] };
    const none = { id: 't2', live: [] };
    expect(isExpanded(withLive, new Map())).toBe(true);
    expect(isExpanded(none, new Map())).toBe(false);
    expect(isExpanded(withLive, new Map([['t1', false]]))).toBe(false);
    expect(isExpanded(none, new Map([['t2', true]]))).toBe(true);
  });
});
