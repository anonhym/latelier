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
 * The height of a list that has no page to fill: as tall as its rows are as
 * measured (`heightOf` answers the estimate for one not measured yet), up to
 * `MAX_LIST_HEIGHT`. Rows past the cap are not counted: the sum stops there.
 */
export function selfSizedHeight(rowCount: number, heightOf: (index: number) => number): number {
  let total = 0;
  for (let i = 0; i < rowCount && total < MAX_LIST_HEIGHT; i++) total += heightOf(i);
  return Math.min(total, MAX_LIST_HEIGHT);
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

/** The index of the row with call id `id`, or -1 when `id` is null or no row has it. */
export function rowIndexOf(rows: ReadonlyArray<{ id: string }>, id: string | null): number {
  return rows.findIndex((r) => r.id === id);
}

/**
 * How many rows now sit above the row that was first: the calls pushed live
 * since. 0 when nothing was before (`firstId` null) or the row is gone, so a
 * different list is never read as a shifted one.
 */
export function prependedCount(firstId: string | null, rows: ReadonlyArray<{ id: string }>): number {
  return Math.max(0, rowIndexOf(rows, firstId));
}
