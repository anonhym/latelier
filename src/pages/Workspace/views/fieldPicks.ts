// Which fields of one document are selected in its field tree (W06 §8.18).
// Pure, and apart from `DocFieldTree.tsx`, so the range rules get fast tests.
import { literalSegments } from '../literalField';
import type { DraggedField } from '../builder';
import type { FlatFieldRow } from './docFieldFlatten';
import { keySegments, pathCoversSubtree } from './fieldPathKey';

export interface FieldPicks {
  /** Row keys (`FlatFieldRow.path`), some of them perhaps inside a collapsed field. */
  picked: ReadonlySet<string>;
  /** What was picked before the range being drawn: a range adds to it. */
  base: ReadonlySet<string>;
  /**
   * Where the range being drawn starts, and the row it has reached. The tree
   * sets `head` to null once the active row leaves it: that range is over.
   */
  anchor: string | null;
  head: string | null;
}

const NONE: ReadonlySet<string> = new Set();
export const NO_PICKS: FieldPicks = { picked: NONE, base: NONE, anchor: null, head: null };

/** A field holding BSON's `undefined` has no condition to make, so it is never selected, as it is never dragged. */
export function isPickable(row: FlatFieldRow): boolean {
  return row.value !== undefined;
}

/** A plain click: nothing selected, and the next range starts at this row. */
export function clearPicks(path: string): FieldPicks {
  return { ...NO_PICKS, anchor: path, head: path };
}

export function togglePick(picks: FieldPicks, path: string): FieldPicks {
  const picked = new Set(picks.picked);
  if (!picked.delete(path)) picked.add(path);
  return { picked, base: picked, anchor: path, head: path };
}

/**
 * Selects from the anchor to `to`. The anchor holds while the active row is
 * still where the last pick left it; once the user moved on, the range starts
 * at the active row instead and what is already selected is kept.
 */
export function extendPicks(
  picks: FieldPicks,
  rows: readonly FlatFieldRow[],
  active: string,
  to: string,
): FieldPicks {
  const indexOf = (path: string | null) => rows.findIndex((r) => r.path === path);
  const going = picks.head === active && indexOf(picks.anchor) >= 0;
  const anchor = going ? picks.anchor : active;
  const base = going ? picks.base : picks.picked;
  const [from, until] = [indexOf(anchor), indexOf(to)].sort((a, b) => a - b);
  // One end has left the list since: nothing to draw a range between.
  if (from < 0) return picks;
  const range = rows.slice(from, until + 1).filter(isPickable).map((r) => r.path);
  return { picked: new Set([...base, ...range]), base, anchor, head: to };
}

/**
 * The selected rows on screen, in document order, by row key. A row inside a
 * collapsed field is left out: what a drag adds is what the user can see.
 */
export function visiblePicks(
  rows: readonly FlatFieldRow[],
  picked: ReadonlySet<string>,
): ReadonlyMap<string, FlatFieldRow> {
  return new Map(rows.filter((r) => picked.has(r.path) && isPickable(r)).map((r) => [r.path, r]));
}

/** Whether any selected row is at or below `path`, so that row has selection to paint or pass down. */
export function coversPick(path: string, picks: ReadonlyMap<string, unknown>): boolean {
  for (const p of picks.keys()) if (pathCoversSubtree(path, p)) return true;
  return false;
}

/** The fields an action on the row at `path` takes: the whole selection when the row is one of several selected. */
export function pickedFields(
  path: string,
  picks: ReadonlyMap<string, FlatFieldRow>,
): DraggedField[] | undefined {
  if (picks.size < 2 || !picks.has(path)) return undefined;
  return [...picks.values()].map((r) => ({
    field: r.fieldPath,
    value: r.value,
    segments: literalSegments(keySegments(r.path)),
  }));
}
