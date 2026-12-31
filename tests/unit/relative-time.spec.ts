import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { exactTime, relativeTime } from '../../src/utils/relativeTime';

const NOW = Date.parse('2026-11-18T03:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const back = (ms: number) => new Date(NOW - ms).toISOString();

describe('relativeTime', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    [-DAY, 'just now'],
    [0, 'just now'],
    [MINUTE - 1, 'just now'],
    [MINUTE, '1m ago'],
    [HOUR - 1, '59m ago'],
    [HOUR, '1h ago'],
    [DAY - 1, '23h ago'],
    [DAY, '1d ago'],
    [7 * DAY - 1, '6d ago'],
    [7 * DAY, '1w ago'],
    [35 * DAY - 1, '4w ago'],
  ])('%d ms back is %s', (ms, text) => {
    expect(relativeTime(back(ms), 'UTC')).toBe(text);
  });

  it('is the calendar day in the zone from five weeks on', () => {
    expect(relativeTime(back(35 * DAY), 'UTC')).toBe('2026-10-14');
    expect(relativeTime(back(35 * DAY), 'America/New_York')).toBe('2026-10-13');
  });

  it.each([undefined, '', 'nope'])('gives the fallback for %j', (iso) => {
    expect(relativeTime(iso, 'UTC')).toBe('');
    expect(relativeTime(iso, 'UTC', '—')).toBe('—');
  });
});

describe('exactTime', () => {
  it('is the full date and time in the zone', () => {
    expect(exactTime('2026-11-18T03:01:24.000Z', 'America/New_York')).toBe('2026-11-17 22:01:24 EST');
  });

  it.each([undefined, '', 'nope'])('is undefined for %j, so the element gets no tooltip', (iso) => {
    expect(exactTime(iso, 'UTC')).toBeUndefined();
  });
});
