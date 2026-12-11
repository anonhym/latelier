import { describe, it, expect } from 'vitest';
import {
  callsFilter,
  isTruncatedMarker,
  sessionKeyFitsSort,
  sessionSortKey,
  sessionsFilter,
  sessionsOrderBy,
} from '../../electron/agent/callQuery';
import { FAILED_OUTCOME_SQL, REFUSED_OUTCOME_SQL } from '../../electron/agent/outcomeClass';

describe('callsFilter', () => {
  it('has no WHERE for every outcome and no filter', () => {
    expect(callsFilter({ outcome: 'all', limit: 50 })).toEqual({ where: '', params: {} });
  });

  it('binds each named filter to its column, by name', () => {
    expect(
      callsFilter({
        outcome: 'all',
        limit: 10,
        sessionId: 's',
        tokenId: 't',
        connectionId: 'c',
        database: 'd',
        collection: 'k',
        tool: 'find',
      }),
    ).toEqual({
      where:
        'WHERE session_id = @sessionId AND token_id = @tokenId AND connection_id = @connectionId AND database = @database AND collection = @collection AND tool = @tool',
      params: { sessionId: 's', tokenId: 't', connectionId: 'c', database: 'd', collection: 'k', tool: 'find' },
    });
  });

  it('keeps an empty-string filter: it names a value, not an absence', () => {
    expect(callsFilter({ outcome: 'all', limit: 1, database: '' })).toEqual({ where: 'WHERE database = @database', params: { database: '' } });
  });

  it('maps ok to the ok outcome only', () => {
    expect(callsFilter({ outcome: 'ok', limit: 1 }).where).toBe("WHERE outcome = 'ok'");
  });

  it('maps refused to the refused codes only', () => {
    expect(callsFilter({ outcome: 'refused', limit: 1 }).where).toBe(`WHERE ${REFUSED_OUTCOME_SQL}`);
    expect(REFUSED_OUTCOME_SQL).toContain("'NOT_OPEN'");
    expect(REFUSED_OUTCOME_SQL).not.toContain("'TIMEOUT'");
  });

  it('maps failed to every outcome that is not ok, the asking round or refused', () => {
    expect(callsFilter({ outcome: 'failed', limit: 1 }).where).toBe(`WHERE ${FAILED_OUTCOME_SQL}`);
    expect(FAILED_OUTCOME_SQL).not.toContain("'TIMEOUT'");
  });

  it('puts the outcome clause next to the other filters', () => {
    expect(callsFilter({ outcome: 'failed', limit: 1, tool: 'find' }).where).toBe(`WHERE tool = @tool AND ${FAILED_OUTCOME_SQL}`);
  });

  it('bounds the time from below, inclusive, as a bound value', () => {
    expect(callsFilter({ outcome: 'all', limit: 1, since: '2026-01-01T00:00:00.000Z' })).toEqual({
      where: 'WHERE ts >= @since',
      params: { since: '2026-01-01T00:00:00.000Z' },
    });
  });

  it('puts since after the named filters and the outcome, before the page cursor', () => {
    expect(callsFilter({ outcome: 'ok', limit: 1, tool: 'find', since: 'S', before: { ts: 'B', id: 'i' } })).toEqual({
      where: "WHERE tool = @tool AND outcome = 'ok' AND ts >= @since AND (ts < @beforeTs OR (ts = @beforeTs AND id < @beforeId))",
      params: { tool: 'find', since: 'S', beforeTs: 'B', beforeId: 'i' },
    });
  });

  it('keeps an empty-string since: it names a bound, not an absence', () => {
    expect(callsFilter({ outcome: 'all', limit: 1, since: '' }).where).toBe('WHERE ts >= @since');
  });

  it('pages strictly after the last row on (ts, id)', () => {
    expect(callsFilter({ outcome: 'all', limit: 1, tool: 'count', before: { ts: '2026-01-01T00:00:00.000Z', id: 'z' } })).toEqual({
      where: 'WHERE tool = @tool AND (ts < @beforeTs OR (ts = @beforeTs AND id < @beforeId))',
      params: { tool: 'count', beforeTs: '2026-01-01T00:00:00.000Z', beforeId: 'z' },
    });
  });
});

describe('sessionsFilter', () => {
  it('lists only live sessions unless ended ones are asked for', () => {
    expect(sessionsFilter({ includeEnded: false, limit: 5 })).toEqual({ where: 'WHERE ended_at IS NULL', params: {} });
    expect(sessionsFilter({ includeEnded: true, limit: 5 })).toEqual({ where: '', params: {} });
  });

  it('filters by token and pages strictly after the last row on (started_at, id) by default', () => {
    expect(sessionsFilter({ tokenId: 't', includeEnded: true, limit: 5, before: { key: 'S', id: 'i' } })).toEqual({
      where: 'WHERE token_id = @tokenId AND (started_at < @beforeKey OR (started_at = @beforeKey AND id < @beforeId))',
      params: { tokenId: 't', beforeKey: 'S', beforeId: 'i' },
    });
  });

  it.each([
    ['started', 'started_at'],
    ['lastCall', 'COALESCE(last_call_at, started_at)'],
    ['calls', 'call_count'],
  ] as const)('keys the %s cursor on %s, with the id as the tie-break', (sort, column) => {
    const key = sort === 'calls' ? 7 : 'K';
    expect(sessionsFilter({ includeEnded: true, limit: 5, sort, before: { key, id: 'i' } })).toEqual({
      where: `WHERE (${column} < @beforeKey OR (${column} = @beforeKey AND id < @beforeId))`,
      params: { beforeKey: key, beforeId: 'i' },
    });
  });

  it('keeps a cursor key of zero: a session with no calls is a real position', () => {
    expect(sessionsFilter({ includeEnded: true, limit: 5, sort: 'calls', before: { key: 0, id: 'i' } }).params).toEqual({ beforeKey: 0, beforeId: 'i' });
  });

  it('hides only ended sessions with no call: a live session always shows', () => {
    expect(sessionsFilter({ includeEnded: true, limit: 5, hideEmpty: true }).where).toBe('WHERE NOT (ended_at IS NOT NULL AND call_count = 0)');
    expect(sessionsFilter({ includeEnded: true, limit: 5, hideEmpty: false }).where).toBe('');
  });

  it('keeps sessions with a refusal or a failure', () => {
    expect(sessionsFilter({ includeEnded: true, limit: 5, hasProblems: true }).where).toBe('WHERE (refused_count + failed_count) > 0');
    expect(sessionsFilter({ includeEnded: true, limit: 5, hasProblems: false }).where).toBe('');
  });

  it('puts every clause in one conjunction, in a fixed order', () => {
    expect(
      sessionsFilter({ tokenId: 't', includeEnded: false, limit: 5, sort: 'calls', hideEmpty: true, hasProblems: true, before: { key: 3, id: 'i' } }),
    ).toEqual({
      where:
        'WHERE token_id = @tokenId AND ended_at IS NULL AND NOT (ended_at IS NOT NULL AND call_count = 0) AND (refused_count + failed_count) > 0 AND (call_count < @beforeKey OR (call_count = @beforeKey AND id < @beforeId))',
      params: { tokenId: 't', beforeKey: 3, beforeId: 'i' },
    });
  });

  it('never asks the folder of SQL: it is sealed and matched in main', () => {
    expect(sessionsFilter({ includeEnded: true, limit: 5, folder: 'shop' })).toEqual({ where: '', params: {} });
  });
});

describe('sessionsOrderBy', () => {
  it.each([
    [undefined, 'ORDER BY started_at DESC, id DESC'],
    ['started', 'ORDER BY started_at DESC, id DESC'],
    ['lastCall', 'ORDER BY COALESCE(last_call_at, started_at) DESC, id DESC'],
    ['calls', 'ORDER BY call_count DESC, id DESC'],
  ] as const)('orders %s as %s', (sort, orderBy) => {
    expect(sessionsOrderBy(sort)).toBe(orderBy);
  });
});

describe('sessionSortKey', () => {
  const row = { startedAt: 'S', lastCallAt: 'L', callCount: 4 };

  it('is the start, the last call or the call count, by sort', () => {
    expect(sessionSortKey(row, undefined)).toBe('S');
    expect(sessionSortKey(row, 'started')).toBe('S');
    expect(sessionSortKey(row, 'lastCall')).toBe('L');
    expect(sessionSortKey(row, 'calls')).toBe(4);
  });

  it('falls back to the start for a session with no call, as the index expression does', () => {
    expect(sessionSortKey({ ...row, lastCallAt: null }, 'lastCall')).toBe('S');
  });

  it('keeps a call count of zero', () => {
    expect(sessionSortKey({ ...row, callCount: 0 }, 'calls')).toBe(0);
  });
});

describe('sessionKeyFitsSort', () => {
  it('wants a number for calls and text for every other sort', () => {
    expect(sessionKeyFitsSort(3, 'calls')).toBe(true);
    expect(sessionKeyFitsSort('3', 'calls')).toBe(false);
    for (const sort of [undefined, 'started', 'lastCall'] as const) {
      expect(sessionKeyFitsSort('2026-01-01T00:00:00.000Z', sort)).toBe(true);
      expect(sessionKeyFitsSort(3, sort)).toBe(false);
    }
  });
});

describe('isTruncatedMarker', () => {
  const marker = (o: unknown) => JSON.stringify(o);

  it('recognises the marker capRequestJson writes', () => {
    expect(isTruncatedMarker(marker({ truncated: true, bytes: 20_000, head: '{"filter"' }), 16_384)).toBe(true);
  });

  it('needs the size to be over the cap', () => {
    expect(isTruncatedMarker(marker({ truncated: true, bytes: 16_384, head: '' }), 16_384)).toBe(false);
    expect(isTruncatedMarker(marker({ truncated: true, bytes: 16_385, head: '' }), 16_384)).toBe(true);
  });

  it.each([
    ['an Agent that sends {"truncated":true} itself', { truncated: true }],
    ['a fourth key', { truncated: true, bytes: 20_000, head: '', more: 1 }],
    ['a false flag', { truncated: false, bytes: 20_000, head: '' }],
    ['a string flag', { truncated: 'true', bytes: 20_000, head: '' }],
    ['a string size', { truncated: true, bytes: '20000', head: '' }],
    ['a non-string head', { truncated: true, bytes: 20_000, head: 5 }],
    ['a missing head', { truncated: true, bytes: 20_000, other: '' }],
    ['a missing size', { truncated: true, head: '', other: 1 }],
  ])('refuses %s', (_name, value) => {
    expect(isTruncatedMarker(marker(value), 16_384)).toBe(false);
  });

  it('refuses text that does not open like the marker, and text that is not JSON', () => {
    expect(isTruncatedMarker(marker({ bytes: 20_000, truncated: true, head: '' }), 16_384)).toBe(false);
    expect(isTruncatedMarker(' {"truncated":true,"bytes":20000,"head":""}', 16_384)).toBe(false);
    expect(isTruncatedMarker('{"truncated":true,"bytes":20000,"head":', 16_384)).toBe(false);
    expect(isTruncatedMarker('{"filter":{}}', 16_384)).toBe(false);
    // Opens like the marker, but a repeated key leaves the flag false.
    expect(isTruncatedMarker('{"truncated":true,"truncated":false,"bytes":20000,"head":""}', 16_384)).toBe(false);
  });
});
