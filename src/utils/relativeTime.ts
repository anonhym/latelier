import { formatDateTime, formatDay, type TimeZone } from './dateTime';

/**
 * Human-readable "time ago" string for an ISO-8601 timestamp, then
 * the calendar day in `timeZone` once it is more than a month old.
 * Returns `fallback` when the input is missing or unparseable so callers
 * can pick the empty/em-dash variant that fits their layout.
 */
export function relativeTime(iso: string | undefined, timeZone: TimeZone, fallback = ''): string {
  if (!iso) return fallback;
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return fallback;
  const delta = Date.now() - t;
  if (delta < 0 || delta < 60_000) return 'just now';
  const mins = Math.floor(delta / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 5) return `${weeks}w ago`;
  return formatDay(new Date(t), timeZone);
}

/** The exact date and time behind a relative one, for its tooltip; undefined when the input is missing or unparseable. */
export function exactTime(iso: string | undefined, timeZone: TimeZone): string | undefined {
  if (!iso) return undefined;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? undefined : formatDateTime(date, timeZone);
}
