import type { GroupNode, NodePath } from '../filterTree';
import type { ValType } from '@shared/types';
import { pathsEqual } from './treeRows';

export interface TreeEditProps {
  /**
   * The tree as last committed, for an edit to start from. A getter, not the
   * tree: every edit makes a new root, and a row that took it as a prop would
   * render for a keystroke in any other row (#310). Call it from an event, never
   * while rendering.
   */
  getRoot: () => GroupNode;
  /**
   * Commits a new tree. Edits that pass the same `key` back to back are one
   * undo step (typing in one box); structural edits pass none.
   */
  applyEdit: (next: GroupNode, key?: string) => void;
  readOnly: boolean;
  /**
   * `pathKey` of the single group/row currently highlighted as a drop
   * target — or `<pathKey>+group` for the group-with strip under a row —
   * or `null`. Lifted to `FilterDrawer` rather than tracked
   * per-group/row. A per-scope `dragLeave` guard has to correctly
   * special-case handing off to a nested drop-owner vs. a real exit vs. a
   * flicker between plain children — an easy place to get an edge case
   * wrong. With a single shared value there is nothing to hand off — the
   * next scope's own `onDragOver` just overwrites it, which un-highlights
   * the old one for free. The only thing that still needs telling is "the
   * drag ended without landing anywhere I control", which `FilterDrawer`'s
   * one document-level `dragend` listener covers for every level at once.
   */
  activeDropPath: string | null;
  setActiveDropPath: (path: string | null) => void;
  /**
   * Id of the visually hidden "Excluded" note of the nearest switched-off
   * group around this node, if any. The dimming is visual only; this is the
   * same fact for assistive tech.
   */
  excludedNoteId?: string;
}

/** Where the row sits: among its siblings, which drives the move items' ends, and in what kind of group. */
export interface RowPlaceProps {
  /** The group around the row, which decides what "group with this" makes. */
  parentLogic: GroupNode['logic'];
  canMoveUp: boolean;
  canMoveDown: boolean;
}

/**
 * A row's path is a new array each time its group renders, so it is compared
 * by value; everything else a row takes is stable until it really changes.
 */
export function sameRowProps<P extends { path: NodePath }>(prev: P, next: P): boolean {
  const keys = new Set([...Object.keys(prev), ...Object.keys(next)]) as Set<keyof P>;
  return [...keys].every((k) => (k === 'path' ? pathsEqual(prev.path, next.path) : Object.is(prev[k], next[k])));
}

/**
 * What a row says about its last kind change, shown under the value box while
 * the tree is still the one the change produced (any later edit makes a new
 * tree, which clears it). It holds data, not closures, so the action always
 * runs against the current tree.
 */
export interface RowNotice {
  root: GroupNode;
  /** `rowIdentity` of the row it is about. */
  row: number;
  kind: 'undo' | 'hint';
  text: string;
  /** `undo` steps the tree back; a type applies that type to the value. */
  action: 'undo' | ValType;
}
