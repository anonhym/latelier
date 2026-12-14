// X30 §19.8: a relative time older than five weeks shows the local date, never
// a UTC one. Needs a zone whose date differs from UTC's for part of the day.
import { afterAll, describe, expect, it } from 'vitest';
import { ago, localDate } from '../../src/features/agents/agentsTime';

// Assigning TZ takes effect under vitest's runner. Where it does not (Stryker's
// runner) the expectations below are still built from local-time constructors,
// so they hold in whatever zone the run is in; they just discriminate less.
const savedTz = process.env.TZ;
process.env.TZ = 'America/New_York';
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const DAY = 24 * 60 * 60_000;
const OPTIONS: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };
/** The local date of a local calendar day, built from its parts, not by parsing the text under test. */
const dateOf = (y: number, m: number, d: number) => new Date(y, m, d, 12).toLocaleDateString(undefined, OPTIONS);

describe('ago past five weeks', () => {
  // Now is 2026-12-11 local noon; each time is 40 days back.
  const NOW = new Date(2026, 11, 11, 12, 0).getTime();

  it('shows the local date, with its year, of a time late in the local evening', () => {
    // 2026-11-01 22:30 local: 2026-11-02 in UTC wherever the zone is west of it.
    const evening = new Date(2026, 10, 1, 22, 30);
    expect(ago(evening.toISOString(), NOW)).toBe(dateOf(2026, 10, 1));
  });

  it('shows the local date of a time just after local midnight, which UTC dates the day before in the east', () => {
    const night = new Date(2026, 10, 2, 0, 30);
    expect(ago(night.toISOString(), NOW)).toBe(dateOf(2026, 10, 2));
  });

  it('is the date the machine writes, not the stored ISO text', () => {
    const iso = new Date(2026, 10, 1, 22, 30).toISOString();
    const text = ago(iso, NOW);
    expect(text).not.toBe(iso.slice(0, 10));
    expect(text).toContain('2026');
  });

  it('keeps the relative words up to five weeks, and switches at the fifth', () => {
    expect(ago(new Date(NOW - 34 * DAY).toISOString(), NOW)).toBe('4w ago');
    expect(ago(new Date(NOW - 35 * DAY).toISOString(), NOW)).toBe(localDate(new Date(NOW - 35 * DAY).toISOString()));
  });
});

describe('localDate', () => {
  it('writes the local calendar date and nothing for a missing or bad time', () => {
    expect(localDate(new Date(2026, 0, 5, 23, 59).toISOString())).toBe(dateOf(2026, 0, 5));
    expect(localDate(null)).toBe('');
    expect(localDate(undefined)).toBe('');
    expect(localDate('not a time')).toBe('');
  });
});
