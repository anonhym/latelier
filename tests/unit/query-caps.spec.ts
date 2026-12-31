import { describe, it, expect } from 'vitest';
import { DEFAULT_MAX_EJSON_BYTES } from '../../electron/mongo/ejson';
import { queryBounds } from '../../electron/mongo/timeouts';
import { QUERY_TIME_LIMIT_KEY, prefSetSchema, queryTimeLimitMs } from '../../electron/ipc/prefKeys';
import {
  DEFAULT_QUERY_TIME_LIMIT,
  QUERY_TIME_LIMIT_OPTIONS,
  limitChipText,
  limitExplanation,
} from '../../src/pages/Workspace/queryCaps';
import { QUERY_TIME_LIMIT_PREF_KEY } from '../../src/state/queryTimeLimit';

// The renderer words the caps the main process enforces. If either side moves,
// the sentence the user reads would lie, so the numbers are pinned together.
describe('queryCaps', () => {
  it('offers exactly the time limits main accepts, under the same key', () => {
    expect(QUERY_TIME_LIMIT_PREF_KEY).toBe(QUERY_TIME_LIMIT_KEY);
    expect(QUERY_TIME_LIMIT_OPTIONS).toEqual([10, 30, 60, 120]);
    const accepted = Array.from({ length: 700 }, (_, s) => s).filter(
      (s) => prefSetSchema(QUERY_TIME_LIMIT_KEY)!.safeParse(s).success,
    );
    expect(accepted).toEqual(QUERY_TIME_LIMIT_OPTIONS);
  });

  it('main runs a stored choice in milliseconds, and the renderer\'s default for anything else', () => {
    for (const s of QUERY_TIME_LIMIT_OPTIONS) expect(queryTimeLimitMs(s)).toBe(s * 1000);
    for (const bad of [null, undefined, 0, -1, 31, 3600, '60', Number.NaN, Infinity, {}]) {
      expect([bad, queryTimeLimitMs(bad)]).toEqual([bad, DEFAULT_QUERY_TIME_LIMIT * 1000]);
    }
  });

  it('keeps the 30 s limit the app always had as the default', () => {
    expect(DEFAULT_QUERY_TIME_LIMIT).toBe(30);
  });

  it('puts both caps and the across-pages meaning in the explanation', () => {
    expect(limitExplanation(30)).toBe(
      'Total across all pages. Queries stop after 30 s; results over 50 MB are refused.',
    );
    expect(limitExplanation(120)).toContain('Queries stop after 120 s;');
    expect(DEFAULT_MAX_EJSON_BYTES).toBe(50 * 1024 * 1024);
  });

  it('limitChipText is empty without a limit and "limit N" with one', () => {
    expect(limitChipText(null)).toBeNull();
    expect(limitChipText(10)).toBe('limit 10');
  });
});

describe('queryBounds', () => {
  it('waits on the socket past the limit, and never less than the Connection asks', () => {
    expect(queryBounds(60_000, 30_000)).toEqual({ maxTimeMS: 60_000, socketTimeoutMS: 65_000 });
    expect(queryBounds(30_000, 30_000)).toEqual({ maxTimeMS: 30_000, socketTimeoutMS: 35_000 });
    expect(queryBounds(10_000, 600_000)).toEqual({ maxTimeMS: 10_000, socketTimeoutMS: 600_000 });
  });
});
