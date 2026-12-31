import type { AbstractCursor } from 'mongodb';
import type { queryBounds } from './timeouts.ts';

/**
 * Makes every batch of `cursor` wait on the socket as long as `bounds` allows.
 *
 * The driver gives a per-call socket timeout to a cursor's first batch only and
 * builds every later `getMore` from the cursor's own options, which have no
 * public way to carry it. Without this, one later batch slower than the
 * Connection's socket timeout fails the whole read.
 */
export function boundEveryBatch<C extends AbstractCursor>(cursor: C, bounds: ReturnType<typeof queryBounds>): C {
  (cursor as unknown as { cursorOptions: { socketTimeoutMS?: number } }).cursorOptions.socketTimeoutMS =
    bounds.socketTimeoutMS;
  return cursor;
}
