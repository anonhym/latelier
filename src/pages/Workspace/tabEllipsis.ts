/** A tab's label is cut to this many characters (about the 200px cap at 13px). */
export const TAB_LABEL_MAX_CHARS = 24;

/**
 * `text` cut to at most `max` characters with the middle replaced by `…`, so the
 * start and the end of a long name both stay readable (`audit_events…partitioned`).
 * Counted in code points, so a surrogate pair is never split. A text that fits
 * is returned as it is.
 */
export function middleEllipsis(text: string, max: number): string {
  if (!Number.isInteger(max) || max < 3) {
    throw new RangeError(`middleEllipsis needs an integer max of at least 3, got ${max}`);
  }
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  const keep = max - 1;
  const head = Math.ceil(keep / 2);
  const tail = keep - head;
  return `${chars.slice(0, head).join('')}…${chars.slice(chars.length - tail).join('')}`;
}
