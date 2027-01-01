import type React from 'react';
import { confirmDestructive } from '../../../utils/confirm';
import {
  DRAGGED_FIELD_MIME,
  DRAGGED_FIELDS_MIME,
  parseDragged,
  dropOnRow,
  nodeFromDragged,
  type DraggedField,
} from '../builder';
import {
  updateAt,
  groupWithAt,
  replaceWithAnyOf,
  pairLogic,
  carryDisabled,
  type GroupNode,
  type CondNode,
  type RawNode,
  type NodePath,
} from '../filterTree';
import { pathKey, sameRow } from './treeRows';

/** Whether a drag carries fields: one, or several selected together in a field tree. */
export function carriesFields(e: React.DragEvent): boolean {
  const { types } = e.dataTransfer;
  return types.includes(DRAGGED_FIELD_MIME) || types.includes(DRAGGED_FIELDS_MIME);
}

export const readDragged = (e: React.DragEvent): DraggedField[] =>
  parseDragged((mime) => e.dataTransfer.getData(mime));

interface DropTarget {
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  isActive: boolean;
}

/**
 * The "group with this" strip under a row: shown while a field is over the
 * row or the strip itself, so a drop can pair the dragged field with the row
 * in a new group instead of merging into or replacing it. `logic` is the
 * group the drop makes (`pairLogic` of the row's parent).
 */
export interface GroupWithTarget extends DropTarget {
  visible: boolean;
  logic: '$and' | '$or';
}

/**
 * Row-level drop handlers, shared by `CondRow` and `RawRow`. A drop landing
 * exactly on a row merges/replaces that row (`dropOnRow`)
 * instead of bubbling up to the parent `GroupView`'s handler, which would
 * insert a fresh sibling. `stopPropagation()` is what wins that race — same
 * bubbling-intercepts-parent shape the group level uses between nested
 * groups, one level further in. Same `canAcceptDrop`/`readOnly` guard as
 * `GroupView`'s group-level handler.
 *
 * Highlighting is driven by the shared `activeDropPath` (see `TreeEditProps`)
 * rather than a state local to this hook: `stopPropagation()` here means a
 * bubbled `dragOver` never reaches the parent `GroupView`, so if each level
 * tracked its own on/off flag, something would have to explicitly tell the
 * group its highlight is stale the instant the cursor crosses onto a row.
 * With one shared value, this row's own `onDragOver` claiming it is what
 * un-highlights the group; nothing else has to know.
 */
export function useRowDropHandlers(
  node: CondNode | RawNode,
  path: NodePath,
  getRoot: () => GroupNode,
  parentLogic: GroupNode['logic'],
  applyEdit: (next: GroupNode) => void,
  readOnly: boolean,
  activeDropPath: string | null,
  setActiveDropPath: (path: string | null) => void,
): DropTarget & { groupWith: GroupWithTarget } {
  const key = pathKey(path);
  // Its own key, so the row and its strip never light up together.
  const groupKey = `${key}+group`;
  const canAcceptDrop = (e: React.DragEvent): boolean =>
    !readOnly && carriesFields(e);
  const claim = (e: React.DragEvent): boolean => {
    if (!canAcceptDrop(e)) return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };
  const over = (claimKey: string) => (e: React.DragEvent) => {
    if (!claim(e)) return;
    e.dataTransfer.dropEffect = 'copy';
    if (activeDropPath !== claimKey) setActiveDropPath(claimKey);
  };
  return {
    isActive: activeDropPath === key,
    groupWith: {
      visible: activeDropPath === key || activeDropPath === groupKey,
      isActive: activeDropPath === groupKey,
      logic: pairLogic(parentLogic),
      onDragOver: over(groupKey),
      onDrop: (e) => {
        if (!claim(e)) return;
        setActiveDropPath(null);
        const dragged = readDragged(e);
        if (dragged.length > 0) applyEdit(groupWithAt(getRoot(), path, ...dragged.map(nodeFromDragged)));
      },
    },
    onDragOver: over(key),
    onDrop: (e) => {
      if (!claim(e)) return;
      setActiveDropPath(null);
      const dragged = readDragged(e);
      if (dragged.length === 0) return;
      const root = getRoot();
      // Several fields have no one row to merge into: their OR group takes the
      // row's place, as a different field's condition does.
      const dropped = (): GroupNode =>
        dragged.length === 1
          ? updateAt(root, path, sameRow(node, carryDisabled(node, dropOnRow(node, dragged[0]))))
          : replaceWithAnyOf(root, path, dragged.map(nodeFromDragged));
      // A raw row can hold a hand-typed clause a dropped field would
      // silently overwrite (`mergeOrReplaceDragged` only merges onto an
      // existing `cond`, so a `raw` target always falls to replace). An
      // empty raw row has nothing to lose, so it replaces without asking.
      // Either way the dropped-on row is edited in place, like its own
      // controls edit it (`sameRow`), so a merge into a list keeps that row's
      // value editor, an open "Edit as JSON" included.
      if (node.kind === 'raw' && node.json.trim()) {
        void confirmDestructive({
          title: 'Replace this raw clause?',
          body: `Dropping here replaces this hand-typed clause with ${dragged.length === 1 ? 'a new condition' : 'a new OR group'}. Undo puts it back.`,
          confirmLabel: 'Replace',
        }).then((proceed) => {
          if (proceed) applyEdit(dropped());
        });
        return;
      }
      applyEdit(dropped());
    },
  };
}
