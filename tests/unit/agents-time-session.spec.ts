// X30 §19.3, §19.5: the day-and-clock start of a session and how long it ran.
import { describe, it, expect } from 'vitest';
import { dayAndClock, ranFor } from '../../src/features/agents/agentsTime';

const NOW = new Date(2026, 10, 27, 12, 0).getTime();
const at = (d: number, h: number, m: number, s = 0) => new Date(2026, 10, d, h, m, s).toISOString();

describe('dayAndClock', () => {
  it('reads the day word and the local clock time', () => {
    expect(dayAndClock(at(27, 9, 12), NOW)).toBe('today 09:12');
    expect(dayAndClock(at(26, 18, 5), NOW)).toBe('yesterday 18:05');
    expect(dayAndClock(at(20, 8, 30), NOW)).toBe('Nov 20 08:30');
  });

  it('reads nothing for a missing or bad time', () => {
    expect(dayAndClock(null, NOW)).toBe('');
    expect(dayAndClock(undefined, NOW)).toBe('');
    expect(dayAndClock('not a time', NOW)).toBe('');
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
