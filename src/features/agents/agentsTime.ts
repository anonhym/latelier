/**
 * The time strings of Agents mode, with the clock passed in so every caller,
 * and every test, reads the same "now".
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function parse(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isFinite(t) ? t : null;
}

/**
 * The local calendar date, as the machine's locale writes it ("Oct 23, 2026"):
 * never the stored UTC date, which can be the day before or after. Empty for a
 * missing or bad time.
 */
export function localDate(iso: string | null | undefined): string {
  const t = parse(iso);
  return t === null ? '' : new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/** "just now", "5m ago", "3h ago", "2d ago", "3w ago", then the local date; `fallback` for a missing or bad time. */
export function ago(iso: string | null | undefined, now: number, fallback = ''): string {
  const t = parse(iso);
  if (t === null) return fallback;
  const delta = now - t;
  if (delta < MINUTE) return 'just now';
  const mins = Math.floor(delta / MINUTE);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return localDate(iso);
}

/** How long since `iso`, short: "just now", "34 min", "2 h", "3 d". */
export function elapsedShort(iso: string | null | undefined, now: number): string {
  const t = parse(iso);
  if (t === null) return '';
  const delta = now - t;
  if (delta < MINUTE) return 'just now';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} min`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)} h`;
  return `${Math.floor(delta / DAY)} d`;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** Local wall-clock time, "09:12". */
export function clock(iso: string | null | undefined): string {
  const t = parse(iso);
  if (t === null) return '';
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function startOfDay(t: number): number {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "today", "yesterday", else "Nov 25" (local calendar days). */
export function dayWord(iso: string | null | undefined, now: number): string {
  const t = parse(iso);
  if (t === null) return '';
  const days = Math.round((startOfDay(now) - startOfDay(t)) / DAY);
  if (days === 0) return 'today';
  if (days === 1) return 'yesterday';
  const d = new Date(t);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`;
}

/** "today 09:12", "yesterday 09:12" or "Nov 25 09:12": the day and the local clock time. */
export function dayAndClock(iso: string | null | undefined, now: number): string {
  const day = dayWord(iso, now);
  return day === '' ? '' : `${day} ${clock(iso)}`;
}

/** How long a session ran, short: "under 1 min", "34 min", "2 h", "3 d"; empty when either time is missing or bad. */
export function ranFor(startIso: string | null | undefined, endIso: string | null | undefined): string {
  const start = parse(startIso);
  const end = parse(endIso);
  if (start === null || end === null) return '';
  const delta = Math.max(0, end - start);
  if (delta < MINUTE) return 'under 1 min';
  if (delta < HOUR) return `${Math.floor(delta / MINUTE)} min`;
  if (delta < DAY) return `${Math.floor(delta / HOUR)} h`;
  return `${Math.floor(delta / DAY)} d`;
}

/**
 * The local date and time for a tooltip, as the machine's locale writes them.
 * Never the stored UTC text. Empty for a missing or bad time.
 */
export function localDateTime(iso: string | null | undefined): string {
  const t = parse(iso);
  return t === null ? '' : new Date(t).toLocaleString();
}

/** How far back All activity's Time filter reaches (X30 §19.6). */
export type SinceWindow = 'hour' | 'day' | 'week' | 'month';

/** The Time filter's choices in order, `value` empty for "Any time". */
export const SINCE_OPTIONS: ReadonlyArray<{ value: '' | SinceWindow; label: string }> = [
  { value: '', label: 'Any time' },
  { value: 'hour', label: 'Last hour' },
  { value: 'day', label: 'Last 24 hours' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
];

const WINDOW_MS: Readonly<Record<SinceWindow, number>> = { hour: HOUR, day: DAY, week: 7 * DAY, month: 30 * DAY };

/** The ISO time a Time window starts at, read against `now`: what `list-calls` takes as `since`. */
export function sinceFor(window: SinceWindow, now: number): string {
  return new Date(now - WINDOW_MS[window]).toISOString();
}

/** `value` as a Time window, or undefined for "Any time" and for a value that is none. */
export function asSinceWindow(value: string | undefined): SinceWindow | undefined {
  return Object.hasOwn(WINDOW_MS, value ?? '') ? (value as SinceWindow) : undefined;
}
