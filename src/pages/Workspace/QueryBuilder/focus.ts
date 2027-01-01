import { insertAt, moveAt, type GroupNode, type NodePath } from '../filterTree';
import { emptyCond, pathKey } from './treeRows';

/**
 * Move a row, then put focus back on it.
 *
 * Rows are keyed by `pathKey(childPath)`, which is positional, so after a
 * move React keeps the menu that was at the old index and focus lands on
 * whatever sibling took that slot. For a keyboard user repeating "Move up"
 * that means the second press acts on the wrong row.
 *
 * Stable per-node identities would fix it at the root, but the tree model has
 * no node ids and inventing them is a much larger change than the defect
 * warrants. Re-targeting focus by the row's *new* path is the small fix.
 */
export function moveRowKeepingFocus(
  root: GroupNode,
  path: NodePath,
  delta: number,
  applyEdit: (next: GroupNode) => void,
): void {
  applyEdit(moveAt(root, path, delta));
  const parent = path.slice(0, -1);
  const nextKey = pathKey([...parent, path[path.length - 1]! + delta]);
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>(`[data-row-menu="${nextKey}"]`)
      ?.focus();
  });
}

/**
 * Insert a blank condition beside a row and put the caret in its field box,
 * so composing in the middle of a filter doesn't mean appending at the end and
 * moving the row up step by step. The row is pending, so `queryRaw` is
 * untouched until its field is filled in. Focus is found by the new row's
 * path after the render, the same way `moveRowKeepingFocus` does it.
 */
export function insertRowKeepingFocus(
  root: GroupNode,
  path: NodePath,
  offset: 0 | 1,
  applyEdit: (next: GroupNode) => void,
): void {
  const parent = path.slice(0, -1);
  const index = path[path.length - 1]! + offset;
  applyEdit(insertAt(root, parent, emptyCond(), index));
  focusRowFieldAfterRender([...parent, index]);
}

/** Puts the caret in the field box of the row at `path` once it has rendered. */
export function focusRowFieldAfterRender(path: NodePath): void {
  requestAnimationFrame(() => focusRowInput(path, 'field'));
}

/**
 * Puts the caret in the row's field box, or its value box. A row whose value
 * has no text box (a boolean's switch, a null) takes it in the field box, and
 * a raw clause, which has neither, in its text. `path` may name a group, whose
 * first row takes it.
 */
export function focusRowInput(path: NodePath, which: 'field' | 'value'): void {
  const row = document.querySelector(`[data-row-path="${pathKey(path)}"], [data-group-path="${pathKey(path)}"]`);
  const value =
    which === 'value'
      ? row?.querySelector<HTMLElement>('textarea[placeholder="value"], input[placeholder="add a value, Enter"]')
      : null;
  (
    value ??
    row?.querySelector<HTMLElement>('input[placeholder="field"]') ??
    row?.querySelector<HTMLElement>('textarea')
  )?.focus();
}

/** The filter's first field box, or `+ Condition` when it has no row (the palette's Query…). */
export function focusFirstField(): void {
  const drawer = document.querySelector('[data-group-path="root"]');
  (
    drawer?.querySelector<HTMLElement>('[data-row-path] input[placeholder="field"]') ??
    drawer?.querySelector<HTMLElement>('button[aria-label="Add condition"]')
  )?.focus();
}

/**
 * Scrolls the node at `path` into view once it has rendered. The add controls
 * stay pinned above a list that scrolls, so a row added to a long list would
 * land below the fold and read as the button having done nothing.
 */
export function revealNodeAfterRender(path: NodePath): void {
  const key = pathKey(path);
  requestAnimationFrame(() => {
    document
      .querySelector(`[data-row-path="${key}"], [data-group-path="${key}"]`)
      // jsdom has no `scrollIntoView`.
      ?.scrollIntoView?.({ block: 'nearest' });
  });
}
