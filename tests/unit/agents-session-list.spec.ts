// X30 §19.3: the Agent page's session list — cursors and order per sort, merging
// pages and head reads by id, and the counts it prints.
import { describe, it, expect } from 'vitest';
import {
  callCountParts,
  climbingLiveIds,
  compareSessions,
  dropVanished,
  hasProblem,
  mergeSessions,
  overlayLive,
  passesFilter,
  sessionCursor,
  sessionKey,
  sessionsHeader,
} from '../../src/features/agents/sessionList';
import type { AgentSessionInfo, AgentSessionRow } from '@shared/types';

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

describe('compareSessions in code-unit order', () => {
  // main orders in SQLite, which compares text byte by byte: a capital before a lower-case letter, a hyphen before a digit.
  it('breaks a tie on the id by code unit, not by locale', () => {
    const ids = (rows: AgentSessionRow[]) => rows.sort(compareSessions('started')).map((r) => r.id);
    expect(ids([row('a1'), row('B1')])).toEqual(['a1', 'B1']);
    expect(ids([row('c1'), row('c-9')])).toEqual(['c1', 'c-9']);
    expect(ids([row('é'), row('z')])).toEqual(['é', 'z']);
  });

  it('compares the time keys by code unit too, and an equal key and id as equal', () => {
    const a = row('x', { startedAt: '2026-11-27T09:00:00.000Z' });
    const b = row('y', { startedAt: '2026-11-27T09:00:00.001Z' });
    expect(compareSessions('started')(a, b)).toBeGreaterThan(0);
    expect(compareSessions('started')(b, a)).toBeLessThan(0);
    expect(compareSessions('started')(a, { ...a })).toBe(0);
  });
});

describe('passesFilter', () => {
  it('matches the folder as a lower-case substring of the displayed folder, and leaves out a session with no folder', () => {
    const f = (folder: string | undefined, r: Partial<AgentSessionRow>) => passesFilter(row('a', r), { ...OFF, ...(folder === undefined ? {} : { folder }) });
    expect(f('SHOP', { folder: '~/Projects/shop-api' })).toBe(true);
    expect(f('shop', { folder: '~/Projects/SHOP-api' })).toBe(true);
    expect(f('billing', { folder: '~/Projects/shop-api' })).toBe(false);
    expect(f('shop', { folder: null })).toBe(false);
    // No folder filter, or an empty one, matches every row.
    expect(f(undefined, { folder: null })).toBe(true);
    expect(f('', { folder: null })).toBe(true);
  });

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

describe('overlayLive', () => {
  const live = (over: Partial<{ callCount: number; refusedCount: number; failedCount: number; lastCallAt: string | null }>) => ({
    callCount: 0,
    refusedCount: 0,
    failedCount: 0,
    lastCallAt: null,
    ...over,
  });

  it('shows a live session with the live counts and puts the rows in the sort order again', () => {
    const rows = [row('a', { callCount: 5 }), row('b', { callCount: 3, endedAt: null, endReason: null }), row('c', { callCount: 1 })];
    const out = overlayLive(rows, new Map([['b', live({ callCount: 9, refusedCount: 2, failedCount: 1, lastCallAt: '2026-11-27T11:00:00.000Z' })]]), 'calls');
    expect(out.map((r) => r.id)).toEqual(['b', 'a', 'c']);
    expect(out[0]).toMatchObject({ callCount: 9, refusedCount: 2, failedCount: 1, lastCallAt: '2026-11-27T11:00:00.000Z' });
    // The stored rows are not changed.
    expect(rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(rows[1]!.callCount).toBe(3);
  });

  it('re-sorts by last call', () => {
    const rows = [row('a', { lastCallAt: '2026-11-27T10:00:00.000Z' }), row('b', { endedAt: null, endReason: null, lastCallAt: '2026-11-27T09:00:00.000Z' })];
    expect(overlayLive(rows, new Map([['b', live({ lastCallAt: '2026-11-27T10:30:00.000Z' })]]), 'lastCall').map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('leaves an ended row as it is, even when the live list still names it', () => {
    const rows = [row('a', { callCount: 5 })];
    expect(overlayLive(rows, new Map([['a', live({ callCount: 99 })]]), 'calls')[0]!.callCount).toBe(5);
  });

  it('answers an empty list with an empty list', () => {
    expect(overlayLive([], new Map(), 'started')).toEqual([]);
  });
});

describe('hasProblem', () => {
  it('is true for a refusal or a failure', () => {
    expect(hasProblem({ refusedCount: 0, failedCount: 0 })).toBe(false);
    expect(hasProblem({ refusedCount: 1, failedCount: 0 })).toBe(true);
    expect(hasProblem({ refusedCount: 0, failedCount: 1 })).toBe(true);
  });
});

describe('climbingLiveIds', () => {
  const info = (id: string, over: Partial<AgentSessionInfo> = {}): AgentSessionInfo => ({
    id,
    tokenId: 't1',
    tokenName: 'x',
    clientName: null,
    clientVersion: null,
    folder: null,
    startedAt: '2026-11-27T09:00:00.000Z',
    callCount: 0,
    refusedCount: 0,
    failedCount: 0,
    lastCallAt: null,
    ...over,
  });
  const loaded = [row('m', { callCount: 9 }), row('l', { callCount: 5 })];
  const off = { hideEmpty: false, hasProblems: false };

  it('names a live session that is not loaded and now sorts above the last loaded row', () => {
    expect(climbingLiveIds(loaded, [info('x', { callCount: 6 }), info('y', { callCount: 4 })], 'calls', off)).toEqual(['x']);
  });

  it('breaks a tie with the id, as the sort does', () => {
    expect(climbingLiveIds(loaded, [info('k', { callCount: 5 }), info('m2', { callCount: 5 })], 'calls', off)).toEqual(['m2']);
  });

  it('judges by the start and by the last call under those sorts', () => {
    const rows = [row('a', { startedAt: '2026-11-27T09:00:00.000Z', lastCallAt: '2026-11-27T09:30:00.000Z' })];
    expect(climbingLiveIds(rows, [info('b', { startedAt: '2026-11-27T10:00:00.000Z' })], 'started', off)).toEqual(['b']);
    expect(climbingLiveIds(rows, [info('b', { startedAt: '2026-11-27T08:00:00.000Z' })], 'started', off)).toEqual([]);
    expect(climbingLiveIds(rows, [info('b', { lastCallAt: '2026-11-27T09:45:00.000Z' })], 'lastCall', off)).toEqual(['b']);
    expect(climbingLiveIds(rows, [info('b', { startedAt: '2026-11-27T09:10:00.000Z' })], 'lastCall', off)).toEqual([]);
  });

  it('leaves out a session that is loaded, one the filters leave out, and any when nothing is loaded and none passes', () => {
    expect(climbingLiveIds(loaded, [info('m', { callCount: 99 })], 'calls', off)).toEqual([]);
    expect(climbingLiveIds(loaded, [info('x', { callCount: 99 })], 'calls', { ...off, hasProblems: true })).toEqual([]);
    expect(climbingLiveIds(loaded, [info('x', { callCount: 99, failedCount: 1 })], 'calls', { ...off, hasProblems: true })).toEqual(['x']);
    expect(climbingLiveIds(loaded, [info('x', { callCount: 99, folder: '~/billing' })], 'calls', { ...off, folder: 'shop' })).toEqual([]);
    expect(climbingLiveIds(loaded, [info('x', { callCount: 99, folder: '~/Shop' })], 'calls', { ...off, folder: 'shop' })).toEqual(['x']);
  });

  it('names every live session that passes when nothing is loaded, in code-unit order', () => {
    expect(climbingLiveIds([], [info('b'), info('B'), info('a')], 'calls', off)).toEqual(['B', 'a', 'b']);
  });
});
