import type React from 'react';

/**
 * For a list's `onFocus`: when a control inside it has focus and is then
 * removed, as a row's button is when virtualization unmounts its row (#1134),
 * the list takes the focus. Chromium would otherwise drop it to `<body>`, where
 * the arrow keys do nothing and Tab starts from outside the list.
 *
 * The listener is native because React delivers no events while it commits,
 * which is when a row is removed. Chromium sends `blur` before the element is
 * gone, hence the microtask.
 */
export function keepFocusOnRemoval(e: React.FocusEvent): void {
  const list = e.currentTarget as HTMLElement;
  const control = e.target as HTMLElement;
  // React bubbles focus out of portals too: a menu's items are not the list's.
  if (control === list || !list.contains(control)) return;
  control.addEventListener(
    'blur',
    () =>
      queueMicrotask(() => {
        if (control.isConnected || !list.isConnected) return;
        // Whatever took focus meanwhile keeps it.
        if (document.activeElement !== document.body) return;
        list.focus({ preventScroll: true });
      }),
    { once: true },
  );
}
