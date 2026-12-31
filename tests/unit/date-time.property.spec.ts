import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { formatClock, formatDateTime, formatDay, formatIsoWithOffset, wallTimeToDate } from '../../src/utils/dateTime';

const zone = fc.constantFrom('UTC', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'Pacific/Apia', 'America/St_Johns');
const modern = fc.date({ min: new Date('1971-01-01T00:00:00Z'), max: new Date('2100-12-31T00:00:00Z'), noInvalidDate: true });
const any = fc.date({ noInvalidDate: true });

describe('dateTime properties', () => {
  it('ISO text with an offset names the same instant, in every zone and year', () => {
    fc.assert(
      fc.property(any, zone, (date, z) => {
        expect(new Date(formatIsoWithOffset(date, z)).getTime()).toBe(date.getTime());
      }),
    );
  });

  it('two different times a day or less apart never read the same', () => {
    fc.assert(
      fc.property(modern, fc.integer({ min: 1, max: 86_400_000 }), fc.constantFrom('UTC', 'America/New_York', 'Asia/Kolkata'), (date, gap, z) => {
        expect(formatDateTime(date, z)).not.toBe(formatDateTime(new Date(date.getTime() + gap), z));
      }),
    );
  });

  it('a wall time written from a date reads back as that minute, or the earlier of a repeated one', () => {
    fc.assert(
      fc.property(modern, zone, (date, z) => {
        const minute = Math.floor(date.getTime() / 60_000) * 60_000;
        const write = (d: Date) => `${formatDay(d, z)}T${formatClock(d, z)}`;
        const text = write(new Date(minute));
        const back = wallTimeToDate(text, z)!;
        expect(write(back)).toBe(text);
        expect(back.getTime()).toBeLessThanOrEqual(minute);
        expect(minute - back.getTime()).toBeLessThanOrEqual(3_600_000);
      }),
    );
  });
});
