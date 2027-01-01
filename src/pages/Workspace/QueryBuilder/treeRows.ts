import {
  isGroupNode,
  nodeAt,
  parseFilter,
  printFilter,
  type CondNode,
  type GroupNode,
  type NodePath,
  type NodeProblem,
} from '../filterTree';
import type { CollectionTabState, FilterNode } from '@shared/types';

export const EMPTY_ROOT: GroupNode = { kind: 'group', logic: '$and', children: [] };

/** A fresh condition row: blank field, so pending until the user fills it (W13 §5.4). */
export function emptyCond(): CondNode {
  return { kind: 'cond', field: '', op: '$eq', valType: 'string', value: '' };
}

export function pathsEqual(a: NodePath, b: NodePath): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function pathKey(path: NodePath): string {
  return path.length === 0 ? 'root' : path.join('.');
}

/**
 * A nested group's or row's position counted from 1 (`2.1` = first child of the
 * second), so its controls have names that tell one group from another.
 */
export function groupPosition(path: NodePath): string {
  return path.map((i) => i + 1).join('.');
}

// Which row a node object stands for. Nodes carry no ids and every edit
// makes a new object, so a row's own edits pass its identity on (`sameRow`);
// a node that moved, came back through undo, or was parsed from text keeps
// the identity of the object it is. Keys the value editor, so its local state
// (chips or JSON, half-typed chip, date picker) stays with its row rather
// than with the slot the row is drawn in.
const rowIdentities = new WeakMap<FilterNode, number>();
let lastRowIdentity = 0;

export function rowIdentity(node: FilterNode): number {
  let id = rowIdentities.get(node);
  if (id === undefined) {
    id = ++lastRowIdentity;
    rowIdentities.set(node, id);
  }
  return id;
}

/** `next` is `prev` edited in place: the same row. */
export function sameRow<T extends FilterNode>(prev: FilterNode, next: T): T {
  rowIdentities.set(next, rowIdentity(prev));
  return next;
}

/**
 * Switches a node off or back on. `undefined` rather than `false` when on, so
 * a persisted draft carries the flag only where it means something.
 */
export function toggleDisabled<T extends FilterNode>(node: T): T {
  return { ...node, disabled: !node.disabled || undefined };
}

/** Opacity for the content of a switched-off row or group; its checkbox stays at full strength. */
export function dimFor(node: FilterNode): number | undefined {
  return node.disabled ? 0.5 : undefined;
}

/**
 * What the status line says about the rows: how many there are, how many are
 * switched on (a row inside a switched-off group is off too), and how many of
 * those are still blank, so they sit out of the filter until they're filled in.
 */
function countRows(node: GroupNode, ancestorOff = false): { total: number; on: number; pending: number } {
  const tally = { total: 0, on: 0, pending: 0 };
  const off = ancestorOff || !!node.disabled;
  for (const child of node.children) {
    if (child.kind === 'group') {
      const nested = countRows(child, off);
      tally.total += nested.total;
      tally.on += nested.on;
      tally.pending += nested.pending;
      continue;
    }
    tally.total += 1;
    if (off || child.disabled) continue;
    tally.on += 1;
    if ((child.kind === 'cond' ? child.field : child.json).trim() === '') tally.pending += 1;
  }
  return tally;
}

export function rowsSummary(root: GroupNode): string {
  const { total, on, pending } = countRows(root);
  if (total === 0) return '';
  const noun = total === 1 ? 'condition' : 'conditions';
  const rows = on === total ? `${total} ${noun}` : `${on} of ${total} ${noun} on`;
  return pending > 0 ? `${rows} · ${pending} not filled in` : rows;
}

export type FilterDraft = NonNullable<CollectionTabState['filterDraft']>;

/**
 * Names the rows behind the "N not applied" banner — a condition by its
 * field, a raw clause by what it is — rather than leaving a bare count that's
 * unfindable once the offending row scrolls out of view in a deep tree.
 * `printNode` returns `pending` for a blank field *before* it can raise a
 * problem, so every condition problem is guaranteed a non-blank name.
 */
export function problemLabels(root: GroupNode, problems: NodeProblem[]): string[] {
  const seen = new Set<string>();
  for (const p of problems) {
    const node = nodeAt(root, p.path);
    seen.add(node && node.kind === 'cond' ? node.field : 'raw clause');
  }
  return [...seen];
}

/**
 * The tree a freshly mounted drawer shows (W13 §5.7). The tab's draft wins
 * only while it is still the tree behind `text`: it was recorded against the
 * same text, and printing it gives that text back, or it is blocked (a row
 * that can't print yet, whose problems come back with it). A draft that
 * prints to anything else is ignored rather than trusted, so the drawer never
 * shows a tree other than the one that runs.
 *
 * Text that doesn't parse opens the drawer frozen. A trusted draft is still
 * shown then, frozen, and stands for the text it was recorded against: the
 * bar went bad after the draft was written (a typo, then a tab switch), and
 * putting that text back gives the tree back, as it would have without the
 * switch. With no such draft, no tree stands for any text (`syncedText`
 * `null`).
 */
export function seedTree(
  text: string,
  draft: FilterDraft | undefined,
): { root: GroupNode; readOnly: boolean; problems: NodeProblem[]; syncedText: string | null } {
  const parsed = parseFilter(text);
  // A persisted tree is only data until checked: a malformed one falls back
  // to the text rather than reaching the printer.
  if (draft && (draft.queryRaw === text || !parsed.ok) && isGroupNode(draft.root)) {
    const printed = printFilter(draft.root);
    if (!printed.ok || printed.json === draft.queryRaw) {
      return {
        root: draft.root,
        readOnly: !parsed.ok,
        problems: printed.ok ? [] : printed.problems,
        syncedText: draft.queryRaw,
      };
    }
  }
  return parsed.ok
    ? { root: parsed.root, readOnly: false, problems: [], syncedText: text }
    : { root: EMPTY_ROOT, readOnly: true, problems: [], syncedText: null };
}
