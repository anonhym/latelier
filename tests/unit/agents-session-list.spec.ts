// X30 §19.3: the Agent page's session list — cursors and order per sort, merging
// pages and head reads by id, and the counts it prints.
import { describe, it, expect } from 'vitest';
import {
  callCountParts,
  compareSessions,
  dropVanished,
  mergeSessions,
  passesFilter,
  sessionCursor,
  sessionKey,
  sessionsHeader,
} from '../../src/features/agents/sessionList';
import type { AgentSessionRow } from '@shared/types';

const row = (id: string, over: Partial<AgentSessionRow> = {}): AgentSessionRow => ({
  id,
  tokenId: 't1',
  tokenName: 'x',
  clientName: 'claude-code',
  clientVersion: null,
  folder: null,
  startedAt: '2026-11-27T09:00:00.000Z',
  endedAt: '2026-11-27T09:30:00.000Z',
  endReason: 'client-closed',
  callCount: 1,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
  ...over,
});

const OFF = { hideEmpty: false, hasProblems: false };

describe('sessionKey and sessionCursor', () => {
  it('keys each sort as main does: start, last call else start, call count', () => {
    const r = row('a', { startedAt: '2026-11-27T09:00:00.000Z', lastCallAt: '2026-11-27T09:20:00.000Z', callCount: 7 });
    expect(sessionKey(r, 'started')).toBe('2026-11-27T09:00:00.000Z');
    expect(sessionKey(r, 'lastCall')).toBe('2026-11-27T09:20:00.000Z');
    expect(sessionKey(r, 'calls')).toBe(7);
    expect(sessionKey({ ...r, lastCallAt: null }, 'lastCall')).toBe('2026-11-27T09:00:00.000Z');
    expect(sessionKey({ ...r, callCount: 0 }, 'calls')).toBe(0);
  });

  it("builds the next page's cursor from the key and the id", () => {
    expect(sessionCursor(row('a', { callCount: 4 }), 'calls')).toEqual({ key: 4, id: 'a' });
    expect(sessionCursor(row('b'), 'started')).toEqual({ key: '2026-11-27T09:00:00.000Z', id: 'b' });
  });
});

describe('compareSessions', () => {
  it('orders descending by the key and breaks ties with the id, descending', () => {
    const rows = [row('a', { callCount: 2 }), row('c', { callCount: 10 }), row('b', { callCount: 2 }), row('d', { callCount: 9 })];
    expect(rows.sort(compareSessions('calls')).map((r) => r.id)).toEqual(['c', 'd', 'b', 'a']);
  });

  it('compares call counts as numbers, not as text', () => {
    expect([row('a', { callCount: 9 }), row('b', { callCount: 10 })].sort(compareSessions('calls')).map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('orders by start and by last call', () => {
    const early = row('a', { startedAt: '2026-11-27T08:00:00.000Z', lastCallAt: '2026-11-27T10:00:00.000Z' });
    const late = row('b', { startedAt: '2026-11-27T09:00:00.000Z', lastCallAt: null });
    expect([early, late].sort(compareSessions('started')).map((r) => r.id)).toEqual(['b', 'a']);
    expect([late, early].sort(compareSessions('lastCall')).map((r) => r.id)).toEqual(['a', 'b']);
  });
});

describe('passesFilter', () => {
  it('drops an ended session with no call while empties are hidden, never a live one', () => {
    expect(passesFilter(row('a', { callCount: 0 }), { hideEmpty: true, hasProblems: false })).toBe(false);
    expect(passesFilter(row('a', { callCount: 0, endedAt: null }), { hideEmpty: true, hasProblems: false })).toBe(true);
    expect(passesFilter(row('a', { callCount: 0 }), OFF)).toBe(true);
    expect(passesFilter(row('a', { callCount: 1 }), { hideEmpty: true, hasProblems: false })).toBe(true);
  });

  it('keeps only sessions with a refusal or a failure under Only with problems', () => {
    const only = { hideEmpty: false, hasProblems: true };
    expect(passesFilter(row('a'), only)).toBe(false);
    expect(passesFilter(row('a', { refusedCount: 1 }), only)).toBe(true);
    expect(passesFilter(row('a', { failedCount: 1 }), only)).toBe(true);
    expect(passesFilter(row('a', { refusedCount: 1, failedCount: 1 }), only)).toBe(true);
    expect(passesFilter(row('a'), OFF)).toBe(true);
  });
});

describe('mergeSessions', () => {
  it('shows a row that comes on two pages once, with the newer copy', () => {
    // Under the calls sort a live session's key moves between two reads, so a later page can hold it again.
    const first = [row('a', { callCount: 9 }), row('b', { callCount: 5 })];
    const second = [row('b', { callCount: 11 }), row('c', { callCount: 1 })];
    const merged = mergeSessions(first, second, 'calls', OFF);
    expect(merged.map((r) => [r.id, r.callCount])).toEqual([
      ['b', 11],
      ['a', 9],
      ['c', 1],
    ]);
  });

  it('puts a new head row on top and keeps the rows loaded below it', () => {
    const loaded = [row('b', { startedAt: '2026-11-27T08:00:00.000Z' }), row('a', { startedAt: '2026-11-27T07:00:00.000Z' })];
    const merged = mergeSessions(loaded, [row('n', { startedAt: '2026-11-27T09:00:00.000Z', endedAt: null })], 'started', OFF);
    expect(merged.map((r) => r.id)).toEqual(['n', 'b', 'a']);
  });

  it('lets a head copy that ended with no call go while empties are hidden', () => {
    const loaded = [row('l', { endedAt: null, callCount: 0 })];
    const merged = mergeSessions(loaded, [row('l', { endedAt: '2026-11-27T09:40:00.000Z', callCount: 0 })], 'started', { hideEmpty: true, hasProblems: false });
    expect(merged).toEqual([]);
  });
});

describe('dropVanished', () => {
  const t = (h: number) => `2026-11-27T${String(h).padStart(2, '0')}:00:00.000Z`;
  const loaded = [row('a', { startedAt: t(10) }), row('b', { startedAt: t(9) }), row('c', { startedAt: t(8) }), row('old', { startedAt: t(1) })];
  const none = () => false;

  it('drops a loaded row the full head covers and does not list, once it is not live', () => {
    // The head (limit 2) lists a and c; b sits inside its range and is missing, so it no longer matches.
    const head = [loaded[0]!, loaded[2]!];
    expect(dropVanished(loaded, head, 'started', 2, none).map((r) => r.id)).toEqual(['a', 'c', 'old']);
  });

  it('keeps a missing row that is still live, and rows older than the head reached', () => {
    const head = [loaded[0]!, loaded[2]!];
    expect(dropVanished(loaded, head, 'started', 2, (id) => id === 'b').map((r) => r.id)).toEqual(['a', 'b', 'c', 'old']);
  });

  it('judges nothing by a head shorter than its limit: a folder filter can return a short page', () => {
    expect(dropVanished(loaded, [loaded[0]!], 'started', 2, none)).toHaveLength(4);
    expect(dropVanished(loaded, [], 'started', 2, none)).toHaveLength(4);
  });
});

describe('callCountParts', () => {
  it('reads calls, refused and failed, the last two tinted only when non-zero', () => {
    expect(callCountParts({ callCount: 12, refusedCount: 2, failedCount: 1 })).toEqual([
      { text: '12 calls', tone: 'neutral' },
      { text: '2 refused', tone: 'warn' },
      { text: '1 failed', tone: 'error' },
    ]);
    expect(callCountParts({ callCount: 1, refusedCount: 0, failedCount: 0 })).toEqual([
      { text: '1 call', tone: 'neutral' },
      { text: '0 refused', tone: 'neutral' },
      { text: '0 failed', tone: 'neutral' },
    ]);
  });
});

describe('sessionsHeader', () => {
  it('counts sessions and, while empties are hidden, says how many', () => {
    expect(sessionsHeader(61, 59, true)).toBe('61 sessions · 59 empty hidden');
    expect(sessionsHeader(61, 59, false)).toBe('61 sessions');
    expect(sessionsHeader(61, 0, true)).toBe('61 sessions');
    expect(sessionsHeader(1, 0, true)).toBe('1 session');
  });
});
