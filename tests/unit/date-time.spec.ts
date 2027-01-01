import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import {
  calendarDaysBetween,
  formatClock,
  formatLiveTime,
  formatDateTime,
  formatDay,
  formatIsoWithOffset,
  isTimeZone,
  timeZoneNames,
  wallTimeToDate,
} from '../../src/utils/dateTime';

const NY = 'America/New_York';
const KOLKATA = 'Asia/Kolkata';

describe('formatDateTime', () => {
  const date = new Date('2026-11-18T13:01:24Z');

  it.each([
    ['UTC', '2026-11-18 13:01:24 UTC'],
    ['America/Toronto', '2026-11-18 08:01:24 EST'],
    [KOLKATA, '2026-11-18 18:31:24 GMT+5:30'],
    ['Asia/Tokyo', '2026-11-18 22:01:24 GMT+9'],
  ])('writes the date in %s', (zone, text) => {
    expect(formatDateTime(date, zone)).toBe(text);
  });

  it('jumps from 01:59 EST to 03:00 EDT when the clocks go forward', () => {
    expect(formatDateTime(new Date('2026-03-08T06:59:59Z'), NY)).toBe('2026-03-08 01:59:59 EST');
    expect(formatDateTime(new Date('2026-03-08T07:00:00Z'), NY)).toBe('2026-03-08 03:00:00 EDT');
  });

  it('tells the two 01:30s apart when the clocks go back', () => {
    expect(formatDateTime(new Date('2026-11-01T05:30:00Z'), NY)).toBe('2026-11-01 01:30:00 EDT');
    expect(formatDateTime(new Date('2026-11-01T06:30:00Z'), NY)).toBe('2026-11-01 01:30:00 EST');
  });

  it('crosses the date line with the zone', () => {
    expect(formatDateTime(new Date('2026-01-01T03:00:00Z'), 'America/Toronto')).toBe('2025-12-31 22:00:00 EST');
  });

  it('shows midnight as 00, not 24', () => {
    expect(formatDateTime(new Date('2026-11-18T00:00:05Z'), 'UTC')).toBe('2026-11-18 00:00:05 UTC');
  });

  it('writes milliseconds only when there are some, padded', () => {
    expect(formatDateTime(new Date('2026-11-18T13:01:24.007Z'), 'UTC')).toBe('2026-11-18 13:01:24.007 UTC');
    expect(formatDateTime(new Date('2026-11-18T13:01:24.120Z'), 'UTC')).toBe('2026-11-18 13:01:24.120 UTC');
  });

  it('pads a year under 1000', () => {
    expect(formatDateTime(new Date('0845-06-01T12:00:00Z'), 'UTC')).toBe('0845-06-01 12:00:00 UTC');
  });

  it.each(['0001-01-01T00:00:00.000Z', '0001-01-01T23:59:59.999Z', '9999-12-31T00:00:00.000Z', '+010000-01-01T00:00:00.000Z', '-000001-01-01T00:00:00.000Z'])(
    'keeps the UTC ISO text of %s, whose year a zone could push out of range',
    (iso) => {
      expect(formatDateTime(new Date(iso), NY)).toBe(iso);
    },
  );

  it('writes in the zone right up to those ends', () => {
    expect(formatDateTime(new Date('0001-01-02T00:00:00Z'), 'UTC')).toBe('0001-01-02 00:00:00 UTC');
    expect(formatDateTime(new Date('9999-12-30T23:59:59.999Z'), 'UTC')).toBe('9999-12-30 23:59:59.999 UTC');
  });

  it('reads undefined as the machine zone', () => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(formatDateTime(date, undefined)).toBe(formatDateTime(date, local));
  });

  it('throws on an unknown zone instead of guessing', () => {
    expect(() => formatDateTime(date, 'Mars/Olympus')).toThrow(RangeError);
  });
});

describe('the formatter cache', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds one formatter per zone, however many dates it writes', () => {
    const zone = 'Pacific/Chatham';
    const build = vi.spyOn(Intl, 'DateTimeFormat');
    formatDateTime(new Date(0), zone);
    formatDateTime(new Date(1), zone);
    formatDay(new Date(2), zone);
    expect(build).toHaveBeenCalledTimes(1);
  });

  describe('when the machine changes zone', () => {
    const SUMMER = new Date('2026-07-18T12:00:00.000Z');
    const RealFormat = Intl.DateTimeFormat;
    let machineZone = 'UTC';
    let build: ReturnType<typeof vi.spyOn>;
    // Stands in for the machine's zone. `process.env.TZ` would not do: it has no effect in a worker thread.
    beforeEach(() => {
      build = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locale, options) {
        return new RealFormat(locale, { ...options, timeZone: options?.timeZone ?? machineZone });
      });
    });
    const moveTo = async (zone: string) => {
      machineZone = zone;
      // The zone is read once per synchronous run.
      await Promise.resolve();
    };
    // The next test starts with the zone unread.
    afterEach(() => Promise.resolve());

    it('follows it between two zones that share an offset today', async () => {
      // In winter New York and Lima are both five hours behind UTC; in summer they are not.
      vi.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(300);
      await moveTo('America/New_York');
      expect(formatDateTime(SUMMER, undefined)).toBe('2026-07-18 08:00:00 EDT');
      await moveTo('America/Lima');
      expect(formatDateTime(SUMMER, undefined)).toBe('2026-07-18 07:00:00 GMT-5');
      expect(wallTimeToDate('2026-07-18T07:00', undefined)?.toISOString()).toBe(SUMMER.toISOString());
    });

    it('follows it when a named zone is written first', async () => {
      await moveTo('America/New_York');
      formatDateTime(SUMMER, undefined);
      await moveTo('Asia/Tokyo');
      formatDateTime(SUMMER, 'UTC');
      expect(formatDateTime(SUMMER, undefined)).toBe('2026-07-18 21:00:00 GMT+9');
    });

    it('reads the zone once per synchronous run, and keeps the formatter while it stays', async () => {
      await moveTo('America/New_York');
      formatDateTime(SUMMER, undefined);
      await Promise.resolve();
      build.mockClear();
      formatDateTime(SUMMER, undefined);
      formatDateTime(SUMMER, undefined);
      expect(build).toHaveBeenCalledTimes(1);
    });
  });

  it('says which part is missing if Intl leaves one out', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts').mockReturnValue([{ type: 'year', value: '2026' }]);
    expect(() => formatDateTime(new Date(0), 'UTC')).toThrow('Intl.DateTimeFormat gave no hour part for 1970-01-01T00:00:00.000Z');
  });
});

describe('formatDay, formatClock and calendarDaysBetween', () => {
  const lateEvening = new Date('2026-11-18T03:05:59Z');

  it('give the day and the minute of the zone', () => {
    expect(formatDay(lateEvening, NY)).toBe('2026-11-17');
    expect(formatClock(lateEvening, NY)).toBe('22:05');
    expect(formatDay(lateEvening, 'UTC')).toBe('2026-11-18');
    expect(formatClock(lateEvening, 'UTC')).toBe('03:05');
  });

  it('fall back to UTC together outside the readable years', () => {
    const first = new Date('0001-01-01T00:07:00Z');
    expect([formatDay(first, NY), formatClock(first, NY)]).toEqual(['0001-01-01', '00:07']);
    const far = new Date('+012026-05-06T07:08:00Z');
    expect([formatDay(far, NY), formatClock(far, NY)]).toEqual(['+012026-05-06', '07:08']);
  });

  it('count midnights in the zone, not blocks of 24 hours', () => {
    const later = new Date('2026-11-18T05:30:00Z');
    expect(calendarDaysBetween(lateEvening, later, NY)).toBe(1);
    expect(calendarDaysBetween(lateEvening, later, 'UTC')).toBe(0);
    // Across the 25-hour day of the fall change.
    expect(calendarDaysBetween(new Date('2026-10-31T12:00:00Z'), new Date('2026-11-02T12:00:00Z'), NY)).toBe(2);
    expect(calendarDaysBetween(later, lateEvening, NY)).toBe(-1);
  });
});

describe('formatLiveTime', () => {
  it('always shows the milliseconds, in the zone', () => {
    expect(formatLiveTime(new Date('2027-01-01T22:02:14.902Z'), 'America/Toronto')).toBe('17:02:14.902');
    expect(formatLiveTime(new Date('2027-01-01T22:02:14.005Z'), 'UTC')).toBe('22:02:14.005');
    expect(formatLiveTime(new Date('2027-01-01T22:02:14Z'), 'UTC')).toBe('22:02:14.000');
  });
});

describe('formatIsoWithOffset', () => {
  it.each([
    ['2026-11-18T13:01:24.000Z', NY, '2026-11-18T08:01:24.000-05:00'],
    ['2026-07-18T13:01:24.120Z', NY, '2026-07-18T09:01:24.120-04:00'],
    ['2026-11-18T13:01:24.000Z', KOLKATA, '2026-11-18T18:31:24.000+05:30'],
    ['2026-11-18T13:01:24.000Z', 'Pacific/Kiritimati', '2026-11-19T03:01:24.000+14:00'],
    ['2026-11-18T13:01:24.000Z', 'America/St_Johns', '2026-11-18T09:31:24.000-03:30'],
    // Before 1970 the milliseconds count up from the second below.
    ['1969-12-31T23:59:59.250Z', NY, '1969-12-31T18:59:59.250-05:00'],
  ])('%s in %s', (iso, zone, text) => {
    expect(formatIsoWithOffset(new Date(iso), zone)).toBe(text);
    expect(new Date(text).toISOString()).toBe(iso);
  });

  it('keeps Z for UTC, an offset with seconds and a year at the ends', () => {
    expect(formatIsoWithOffset(new Date('2026-11-18T13:01:24.000Z'), 'UTC')).toBe('2026-11-18T13:01:24.000Z');
    // New York ran on local mean time, 4:56:02 behind, until 1883.
    expect(formatIsoWithOffset(new Date('1850-01-01T12:00:00.000Z'), NY)).toBe('1850-01-01T12:00:00.000Z');
    expect(formatIsoWithOffset(new Date('0001-01-01T00:00:00.000Z'), NY)).toBe('0001-01-01T00:00:00.000Z');
  });

  it('keeps the Z form for year 0, which Intl would read as year 1', () => {
    const date = new Date('0000-12-29T22:00:00.000Z');
    expect(formatIsoWithOffset(date, 'UTC')).toBe(date.toISOString());
  });
});

describe('wallTimeToDate', () => {
  const read = (text: string, zone: string) => wallTimeToDate(text, zone)?.toISOString();

  it('reads the text as a time in the zone, on either side of a clock change', () => {
    expect(read('2026-01-15T09:30', NY)).toBe('2026-01-15T14:30:00.000Z');
    expect(read('2026-07-15T09:30', NY)).toBe('2026-07-15T13:30:00.000Z');
    expect(read('2026-07-15T09:30', 'UTC')).toBe('2026-07-15T09:30:00.000Z');
    expect(read('2026-07-15T03:00', KOLKATA)).toBe('2026-07-14T21:30:00.000Z');
  });

  it('is right just before and just after each change', () => {
    expect(read('2026-03-08T01:59', NY)).toBe('2026-03-08T06:59:00.000Z');
    expect(read('2026-03-08T03:00', NY)).toBe('2026-03-08T07:00:00.000Z');
    expect(read('2026-11-01T00:59', NY)).toBe('2026-11-01T04:59:00.000Z');
    expect(read('2026-11-01T02:00', NY)).toBe('2026-11-01T07:00:00.000Z');
  });

  it('moves a time the clocks skip forward by the gap', () => {
    expect(read('2026-03-08T02:30', NY)).toBe('2026-03-08T07:30:00.000Z');
  });

  it('takes the first of a time the clocks repeat', () => {
    expect(read('2026-11-01T01:30', NY)).toBe('2026-11-01T05:30:00.000Z');
  });

  it('reads the ends of the readable years as UTC, as they are written', () => {
    expect(read('0001-01-01T00:00', NY)).toBe('0001-01-01T00:00:00.000Z');
    expect(read('9999-12-31T23:59', NY)).toBe('9999-12-31T23:59:00.000Z');
    expect(read('9998-12-31T23:59', NY)).toBe('9999-01-01T04:59:00.000Z');
  });

  it.each(['', 'x', '2026-13-01T00:00'])('is null for %j', (text) => {
    expect(wallTimeToDate(text, NY)).toBeNull();
  });
});

describe('isTimeZone and timeZoneNames', () => {
  it('knows real zones and refuses anything else', () => {
    expect(isTimeZone(NY)).toBe(true);
    expect(isTimeZone('UTC')).toBe(true);
    for (const bad of ['Mars/Olympus', 'local', '', undefined, null, 5]) expect(isTimeZone(bad)).toBe(false);
  });

  it('passes on an error that is not about the name', () => {
    const boom = new Error('boom');
    const spy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function () {
      throw boom;
    } as never);
    try {
      expect(() => isTimeZone(NY)).toThrow(boom);
    } finally {
      spy.mockRestore();
    }
  });

  it('lists UTC first and once, then the IANA zones, every one usable', () => {
    const names = timeZoneNames();
    expect(names[0]).toBe('UTC');
    expect(names).toContain(NY);
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => !isTimeZone(n))).toEqual([]);
  });

  it('offers a renamed zone once, in its place, under its current name', () => {
    const spy = vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Asia/Bangkok', 'Asia/Calcutta', 'Asia/Kolkata', 'Asia/Dhaka', 'Europe/Kiev']);
    try {
      expect(timeZoneNames()).toEqual(['UTC', 'Asia/Bangkok', 'Asia/Dhaka', 'Asia/Kolkata', 'Europe/Kyiv']);
    } finally {
      spy.mockRestore();
    }
  });

  it.each([
    'Africa/Asmara',
    'America/Argentina/Buenos_Aires',
    'America/Argentina/Catamarca',
    'America/Argentina/Cordoba',
    'America/Argentina/Jujuy',
    'America/Argentina/Mendoza',
    'America/Atikokan',
    'America/Indiana/Indianapolis',
    'America/Kentucky/Louisville',
    'America/Nuuk',
    'Asia/Ho_Chi_Minh',
    'Asia/Kathmandu',
    'Asia/Kolkata',
    'Asia/Yangon',
    'Atlantic/Faroe',
    'Europe/Kyiv',
    'Pacific/Chuuk',
    'Pacific/Kanton',
    'Pacific/Pohnpei',
  ])('lists %s', (name) => {
    expect(timeZoneNames()).toContain(name);
  });

  it('does not list UTC twice on a build whose Intl includes it', () => {
    const spy = vi.spyOn(Intl, 'supportedValuesOf').mockReturnValue(['Asia/Tokyo', 'UTC']);
    try {
      expect(timeZoneNames()).toEqual(['UTC', 'Asia/Tokyo']);
    } finally {
      spy.mockRestore();
    }
  });
});
