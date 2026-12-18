// The tab strip's own keyboard moves (X19 tablist pattern): Left/Right step
// to the neighbouring tab, Home/End jump to the ends. They move focus only;
// activating a tab (Enter/Space) stays a separate act, because activating a
// Dormant tab connects its Connection and arrowing past one must not do that.

export type TabNavKey = 'ArrowLeft' | 'ArrowRight' | 'Home' | 'End';

interface KeyLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/**
 * Whether this is a bare navigation key. A modified arrow is somebody else's:
 * ⌘⌥←/→ cycles the Focused Tab, and Shift+arrow belongs to text selection.
 */
export function isTabNavKey(e: KeyLike): e is KeyLike & { key: TabNavKey } {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  return e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End';
}

/**
 * The tab `key` moves focus to from `currentId`, in on-screen `order`; Left and
 * Right wrap at the ends. Null when `currentId` is not drawn, which leaves
 * focus where it is.
 */
export function movedTab(order: readonly string[], currentId: string, key: TabNavKey): string | null {
  const at = order.indexOf(currentId);
  if (at === -1) return null;
  if (key === 'Home') return order[0]!;
  if (key === 'End') return order[order.length - 1]!;
  const step = key === 'ArrowRight' ? 1 : -1;
  return order[(at + step + order.length) % order.length]!;
}

/**
 * The one tab that is a tab stop (roving tabindex): the tab keyboard focus last
 * rested on, while it still belongs to the Focused Tab it was chosen under;
 * otherwise the Focused Tab; otherwise the first tab, so the strip is never
 * unreachable when nothing is focused.
 */
export function tabStopId(
  order: readonly string[],
  focusedId: string | null,
  rover: { id: string; forFocused: string | null } | null,
): string | null {
  if (rover && rover.forFocused === focusedId && order.includes(rover.id)) return rover.id;
  if (focusedId !== null && order.includes(focusedId)) return focusedId;
  return order[0] ?? null;
}

/**
 * How far the strip must scroll (negative: left) so a tab sits clear of what is
 * pinned over it: `leftInset` px at the left of the view and `rightInset` at the
 * right. Zero when it already does. A tab too wide for the gap keeps its left
 * edge visible.
 */
export function scrollCorrection(
  tab: { left: number; right: number },
  view: { left: number; right: number },
  leftInset: number,
  rightInset: number,
): number {
  const from = view.left + leftInset;
  const to = view.right - rightInset;
  if (tab.left < from) return tab.left - from;
  if (tab.right > to) return Math.min(tab.right - to, tab.left - from);
  return 0;
}
