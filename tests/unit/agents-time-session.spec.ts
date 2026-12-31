// X30 §19.3, §19.5: the day-and-clock start of a session and how long it ran.
import { describe, it, expect } from 'vitest';
import { asSinceWindow, dayAndClock, shownDateTime, ranFor, SINCE_OPTIONS, sinceFor } from '../../src/features/agents/agentsTime';

const NOW = new Date(2026, 10, 27, 12, 0).getTime();
const at = (d: number, h: number, m: number, s = 0) => new Date(2026, 10, d, h, m, s).toISOString();

describe('dayAndClock', () => {
  it('reads the day word and the local clock time', () => {
    expect(dayAndClock(at(27, 9, 12), NOW, undefined)).toBe('today 09:12');
    expect(dayAndClock(at(26, 18, 5), NOW, undefined)).toBe('yesterday 18:05');
    expect(dayAndClock(at(20, 8, 30), NOW, undefined)).toBe('Nov 20 08:30');
  });

  it('reads nothing for a missing or bad time', () => {
    expect(dayAndClock(null, NOW, undefined)).toBe('');
    expect(dayAndClock(undefined, NOW, undefined)).toBe('');
    expect(dayAndClock('not a time', NOW, undefined)).toBe('');
  });
});

describe('ranFor', () => {
  it('reads minutes, hours and days short', () => {
    expect(ranFor(at(27, 9, 0, 0), at(27, 9, 0, 59))).toBe('under 1 min');
    expect(ranFor(at(27, 9, 0), at(27, 9, 1))).toBe('1 min');
    expect(ranFor(at(27, 9, 0), at(27, 9, 59))).toBe('59 min');
    expect(ranFor(at(27, 9, 0), at(27, 10, 0))).toBe('1 h');
    expect(ranFor(at(26, 9, 0), at(27, 8, 59))).toBe('23 h');
    expect(ranFor(at(25, 9, 0), at(27, 9, 0))).toBe('2 d');
  });

  it('reads nothing when either time is missing or bad, and never a negative span', () => {
    expect(ranFor(null, at(27, 9, 0))).toBe('');
    expect(ranFor(at(27, 9, 0), null)).toBe('');
    expect(ranFor('bad', at(27, 9, 0))).toBe('');
    expect(ranFor(at(27, 9, 0), at(27, 8, 0))).toBe('under 1 min');
  });
});

// X30 §19.6, §19.8: the time cell's tooltip is the local date and time, and the Time filter's windows.
describe('shownDateTime', () => {
  it('writes the machine\'s local date and time, not the stored UTC text', () => {
    const local = new Date(2026, 10, 27, 9, 12, 5);
    const iso = local.toISOString();
    const text = shownDateTime(iso, undefined);
    expect(text).toBe(local.toLocaleString());
    expect(text).not.toBe(iso);
    expect(text).not.toMatch(/[TZ]/);
    // The wall-clock time of the machine, whatever its zone: 09:12:05 or 9:12:05 AM.
    expect(text).toMatch(/\b0?9:12:05/);
  });

  it('reads nothing for a missing or bad time', () => {
    expect(shownDateTime(null, undefined)).toBe('');
    expect(shownDateTime(undefined, undefined)).toBe('');
    expect(shownDateTime('', undefined)).toBe('');
    expect(shownDateTime('not a time', undefined)).toBe('');
  });
});

describe('sinceFor', () => {
  const NOW = Date.UTC(2026, 10, 27, 12, 0, 0);

  it('goes back an hour, a day, seven days or thirty days from now, as an ISO time', () => {
    expect(sinceFor('hour', NOW)).toBe('2026-11-27T11:00:00.000Z');
    expect(sinceFor('day', NOW)).toBe('2026-11-26T12:00:00.000Z');
    expect(sinceFor('week', NOW)).toBe('2026-11-20T12:00:00.000Z');
    expect(sinceFor('month', NOW)).toBe('2026-10-28T12:00:00.000Z');
  });
});

describe('the Time filter options', () => {
  it('offers Any time first, then the four windows in the words of X30 §19.6', () => {
    expect(SINCE_OPTIONS).toEqual([
      { value: '', label: 'Any time' },
      { value: 'hour', label: 'Last hour' },
      { value: 'day', label: 'Last 24 hours' },
      { value: 'week', label: 'Last 7 days' },
      { value: 'month', label: 'Last 30 days' },
    ]);
  });

  it('reads a select value as a window, and anything else as none', () => {
    for (const w of ['hour', 'day', 'week', 'month'] as const) expect(asSinceWindow(w)).toBe(w);
    expect(asSinceWindow('')).toBeUndefined();
    expect(asSinceWindow(undefined)).toBeUndefined();
    expect(asSinceWindow('year')).toBeUndefined();
    // An inherited property name is no window.
    expect(asSinceWindow('toString')).toBeUndefined();
    expect(asSinceWindow('__proto__')).toBeUndefined();
  });
});
