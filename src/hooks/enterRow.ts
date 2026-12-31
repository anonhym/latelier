// Frames, not milliseconds, for the reason `useRovingFocus`'s settle cap gives:
// a slow machine must not run out of time while the row is still on its way.
const MAX_FRAMES = 60;

const CONTROLS = 'button, a[href], input, select, textarea, [tabindex]';

/** Focuses the first control in `row` that Tab would stop on; one that is disabled or hidden refuses focus. */
function focusFirstControl(row: HTMLElement): void {
  for (const el of row.querySelectorAll<HTMLElement>(CONTROLS)) {
    if (el.tabIndex < 0) continue;
    el.focus();
    if (document.activeElement === el) return;
  }
}

/** Tab with no modifier: Shift+Tab leaves the list backwards, and Ctrl+Tab is not focus movement. */
export function isPlainTab(e: { key: string; shiftKey: boolean; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
}

/**
 * Tab from a virtualized list into the controls of its active row, for when the
 * wheel or PageDown has scrolled that row out and unmounted it: the browser
 * would find none of its controls and leave the list. Brings the row back, then
 * focuses its first control. The caller has already prevented the key's default.
 *
 * It waits for the row to hold still for two frames, not only to mount: rows
 * mounting above it are measured a frame later and can push it out again, which
 * would unmount the control that had just taken focus.
 *
 * Every frame it gives up if the list lost focus or names another row, so a key
 * pressed meanwhile wins, and `scroll` never runs for a row that is gone.
 */
export function enterRow(list: Element, rowElementId: string, scroll: () => void): void {
  let framesLeft = MAX_FRAMES;
  let lastTop: number | null = null;
  const check = () => {
    if (document.activeElement !== list) return;
    if (list.getAttribute('aria-activedescendant') !== rowElementId) return;
    const row = document.getElementById(rowElementId);
    const top = row ? row.getBoundingClientRect().top : null;
    if (row && top === lastTop) {
      focusFirstControl(row);
      return;
    }
    lastTop = top;
    scroll();
    framesLeft -= 1;
    if (framesLeft > 0) requestAnimationFrame(check);
  };
  scroll();
  requestAnimationFrame(check);
}
