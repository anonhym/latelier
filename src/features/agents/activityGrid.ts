/**
 * The arithmetic of the All activity grid (X30 §19.6): when the end of the
 * loaded rows is near enough to read older ones, and how tall a list that
 * sizes itself to its rows is.
 */

/** Older rows are read once the last rendered row is within this many of the end. */
export const NEAR_END_ROWS = 10;

/** A collapsed row, divider included, in pixels. */
export const ROW_HEIGHT = 34;

/** The most a list that sizes itself to its rows grows to, in pixels. */
export const MAX_LIST_HEIGHT = 520;

/** Whether the end of the loaded rows has come into view: `stopIndex` is the last row rendered. */
export function nearEnd(stopIndex: number, rowCount: number): boolean {
  return rowCount > 0 && rowCount - 1 - stopIndex <= NEAR_END_ROWS;
}

/**
 * The height of a list that has no page to fill: as tall as its collapsed rows,
 * up to `MAX_LIST_HEIGHT`. A row held open can be any height, so with one the
 * list takes the whole of it.
 */
export function selfSizedHeight(rowCount: number, hasOpenRow: boolean): number {
  return hasOpenRow ? MAX_LIST_HEIGHT : Math.min(MAX_LIST_HEIGHT, rowCount * ROW_HEIGHT);
}

/**
 * Whether the grid asks for older rows now: the end is near, the log has older
 * rows, and no ask is already out for this many rows. `askedAt` is the row
 * count of the last ask: a read that brings no new row (the same page again)
 * must not start another, or a list that stays short would read forever.
 */
export function shouldLoadOlder(stopIndex: number, rowCount: number, exhausted: boolean, askedAt: number): boolean {
  return !exhausted && askedAt !== rowCount && nearEnd(stopIndex, rowCount);
}
