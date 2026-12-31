import type React from 'react';

/**
 * For the scrolling element of a virtualized list whose tab stop is the element
 * around it (#1137). Chromium makes a scroller with no focusable child a tab
 * stop by itself, a second one with no name. `tabIndex={-1}` takes it out of
 * the Tab order but lets a click focus it (X19 §6), so it hands that focus
 * straight to the list, whose keys would not see it otherwise.
 */
export const listScrollerProps = {
  tabIndex: -1,
  onFocus(e: React.FocusEvent<HTMLElement>): void {
    // A row's control taking focus bubbles here too.
    if (e.target !== e.currentTarget) return;
    e.currentTarget.parentElement?.focus({ preventScroll: true });
  },
} as const;
