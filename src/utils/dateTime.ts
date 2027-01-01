/**
 * Every date the app shows for reading is written here, in the time zone it is
 * given. `TimeZone` is an IANA name, or undefined for the machine's own zone;
 * it is a required argument everywhere, so the typechecker finds a caller that
 * forgot it. Nothing here touches what is stored, sent, copied or exported:
 * those stay UTC (X01 §9).
 */
export type TimeZone = string | undefined;

const MINUTE = 60_000;
const DAY = 86_400_000;

// Building an Intl.DateTimeFormat costs far more than using one, and a table
// formats a date per cell while it scrolls.
const formatters = new Map<string, Intl.DateTimeFormat>();

// The name of the zone the local formatter was built in, and whether it was
// already compared with the machine's in this synchronous run.
let localZone: string | null = null;
let localZoneChecked = false;

/**
 * The machine can change zone while the app runs; a kept formatter would go on
 * using the one it was built in. The zone's name is compared, not its offset:
 * New York and Lima share one in winter and not in summer. Reading the name
 * costs about twenty times a format, so a render that prints a whole table
 * reads it once.
 */
function dropStaleLocalFormatter(): void {
  if (localZoneChecked) return;
  localZoneChecked = true;
  queueMicrotask(() => {
    localZoneChecked = false;
  });
  const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (zone !== localZone) formatters.delete('');
  localZone = zone;
}

function formatterFor(timeZone: TimeZone): Intl.DateTimeFormat {
  const key = timeZone ?? '';
  if (timeZone === undefined) dropStaleLocalFormatter();
  let formatter = formatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'short',
    });
    formatters.set(key, formatter);
  }
  return formatter;
}

interface WallTime {
  /** `YYYY-MM-DD`. */
  day: string;
  /** `HH:mm`. */
  minute: string;
  /** `HH:mm:ss`. */
  second: string;
  /** The zone's short name at that moment: `EST`, `UTC`, `GMT+9`. */
  zoneName: string;
}

function wallTime(date: Date, timeZone: TimeZone): WallTime {
  const parts = new Map(formatterFor(timeZone).formatToParts(date).map((p) => [p.type, p.value]));
  const get = (type: Intl.DateTimeFormatPartTypes): string => {
    const value = parts.get(type);
    if (value === undefined) throw new Error(`Intl.DateTimeFormat gave no ${type} part for ${date.toISOString()}`);
    return value;
  };
  const minute = `${get('hour')}:${get('minute')}`;
  return {
    day: `${get('year').padStart(4, '0')}-${get('month')}-${get('day')}`,
    minute,
    second: `${minute}:${get('second')}`,
    zoneName: get('timeZoneName'),
  };
}

// Outside these, a date can fall in year 0 or 10000 in some zone. Intl writes
// 1 BC as year "1", so `0001-01-01T00:00:00Z`, a common "no date" value, would
// read as the wrong year west of Greenwich.
const FIRST_READABLE = Date.parse('0001-01-02T00:00:00Z');
const LAST_READABLE = Date.parse('9999-12-31T00:00:00Z');

function isReadable(date: Date): boolean {
  return date.getTime() >= FIRST_READABLE && date.getTime() < LAST_READABLE;
}

/** `.123`, or nothing on a whole second. */
function millis(date: Date): string {
  const ms = date.getUTCMilliseconds();
  return ms === 0 ? '' : `.${String(ms).padStart(3, '0')}`;
}

/**
 * `2026-11-18 08:01:24 EST`: date, 24-hour time and the zone's short name, with
 * milliseconds only when there are some, so two different dates never read the
 * same. A year outside 1 to 9999 is written as its UTC ISO text. An unknown
 * zone name throws a RangeError rather than falling back silently.
 */
export function formatDateTime(date: Date, timeZone: TimeZone): string {
  if (!isReadable(date)) return date.toISOString();
  const wall = wallTime(date, timeZone);
  return `${wall.day} ${wall.second}${millis(date)} ${wall.zoneName}`;
}

/** `2026-11-18`: the calendar day `date` falls on in `timeZone`. */
export function formatDay(date: Date, timeZone: TimeZone): string {
  return isReadable(date) ? wallTime(date, timeZone).day : date.toISOString().split('T')[0]!;
}

/** `08:01:24.050`: the clock time to the millisecond, always three digits, so a column of them lines up. */
export function formatLiveTime(date: Date, timeZone: TimeZone): string {
  return `${wallTime(date, timeZone).second}.${String(date.getUTCMilliseconds()).padStart(3, '0')}`;
}

/** `08:01`: the 24-hour clock time in `timeZone`. */
export function formatClock(date: Date, timeZone: TimeZone): string {
  return isReadable(date) ? wallTime(date, timeZone).minute : date.toISOString().split('T')[1]!.slice(0, 5);
}

/** How many calendar days `earlier` is before `later` in `timeZone`: 0 for the same day, 1 for the day before. */
export function calendarDaysBetween(earlier: Date, later: Date, timeZone: TimeZone): number {
  return (Date.parse(formatDay(later, timeZone)) - Date.parse(formatDay(earlier, timeZone))) / DAY;
}

/** How far `timeZone` is ahead of UTC at `ms`, in milliseconds. */
function offsetAt(ms: number, timeZone: TimeZone): number {
  const second = Math.floor(ms / 1000) * 1000;
  const wall = wallTime(new Date(second), timeZone);
  return Date.parse(`${wall.day}T${wall.second}Z`) - second;
}

/**
 * The same instant as ISO text carrying the zone's offset
 * (`2026-11-18T08:01:24.000-05:00`), for text that can be read back. UTC, an
 * offset ISO text cannot hold (a zone before standard time, off by seconds) and
 * a year outside 1 to 9999 keep the `Z` form.
 */
export function formatIsoWithOffset(date: Date, timeZone: TimeZone): string {
  if (!isReadable(date)) return date.toISOString();
  const offset = offsetAt(date.getTime(), timeZone);
  if (offset === 0 || offset % MINUTE !== 0) return date.toISOString();
  const minutes = Math.abs(offset) / MINUTE;
  const pad = (n: number) => String(n).padStart(2, '0');
  const shifted = new Date(date.getTime() + offset).toISOString().slice(0, -1);
  return `${shifted}${offset < 0 ? '-' : '+'}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

/**
 * The instant a wall time (`2026-03-04T05:06`) names in `timeZone`, or null
 * when the text is not one. As `new Date(text)` does for the machine's zone: a
 * time the clocks skip moves forward by the gap, and one they repeat is the
 * first of the two. At the ends of the years this module writes in a zone, the
 * text is read as UTC, as it is written.
 */
export function wallTimeToDate(text: string, timeZone: TimeZone): Date | null {
  const asUtc = Date.parse(`${text}Z`);
  if (Number.isNaN(asUtc)) return null;
  if (!isReadable(new Date(asUtc - DAY)) || !isReadable(new Date(asUtc + DAY))) return new Date(asUtc);
  const before = offsetAt(asUtc - DAY, timeZone);
  const after = offsetAt(asUtc + DAY, timeZone);
  const first = asUtc - before;
  if (offsetAt(first, timeZone) === before) return new Date(first);
  const second = asUtc - after;
  return new Date(offsetAt(second, timeZone) === after ? second : first);
}

/** Whether this build knows `name` as a time zone. */
export function isTimeZone(name: unknown): name is string {
  if (typeof name !== 'string' || name === '') return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: name });
    return true;
  } catch (err) {
    if (err instanceof RangeError) return false;
    throw err;
  }
}

// Intl lists these zones under the name IANA has since replaced, so someone
// looking for Kolkata or Kyiv would find nothing. It accepts both names.
const CURRENT_NAMES = new Map([
  ['Africa/Asmera', 'Africa/Asmara'],
  ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
  ['America/Catamarca', 'America/Argentina/Catamarca'],
  ['America/Coral_Harbour', 'America/Atikokan'],
  ['America/Cordoba', 'America/Argentina/Cordoba'],
  ['America/Godthab', 'America/Nuuk'],
  ['America/Indianapolis', 'America/Indiana/Indianapolis'],
  ['America/Jujuy', 'America/Argentina/Jujuy'],
  ['America/Louisville', 'America/Kentucky/Louisville'],
  ['America/Mendoza', 'America/Argentina/Mendoza'],
  ['Asia/Calcutta', 'Asia/Kolkata'],
  ['Asia/Katmandu', 'Asia/Kathmandu'],
  ['Asia/Rangoon', 'Asia/Yangon'],
  ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
  ['Atlantic/Faeroe', 'Atlantic/Faroe'],
  ['Europe/Kiev', 'Europe/Kyiv'],
  ['Pacific/Enderbury', 'Pacific/Kanton'],
  ['Pacific/Ponape', 'Pacific/Pohnpei'],
  ['Pacific/Truk', 'Pacific/Chuuk'],
]);

/** The zones offered in Settings: UTC, which Intl leaves out of its list, then every IANA zone it knows, by its current name. */
export function timeZoneNames(): string[] {
  const zones = Intl.supportedValuesOf('timeZone').map((name) => CURRENT_NAMES.get(name) ?? name);
  return [...new Set(['UTC', ...zones.sort((a, b) => a.localeCompare(b))])];
}
